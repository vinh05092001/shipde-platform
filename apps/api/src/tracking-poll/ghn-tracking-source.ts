import { Prisma } from '@prisma/client';
import type { CarrierCodeEnum } from '@prisma/client';
import type { CarrierVault } from '../carrier-accounts/carrier-vault';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { PrismaService } from '../prisma/prisma.service';
import { boundedText, ghnAnswer } from './ghn-tracking-answer';
import type { PollResult, PollTarget, PreparedTrack, TrackingSource } from './tracking-source';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Registry = Pick<CapabilityRegistry, 'check'>;
type Vault = Pick<CarrierVault, 'ready' | 'open'>;
type Db = Pick<PrismaService, '$transaction'>;

/** Capability checked for every poll call (CARRIER-CAPABILITY-MATRIX "Tracking polling"). */
const CAPABILITY = 'TRACKING_POLL';
const ENVIRONMENTS = ['sandbox', 'production'];
/** GHN order codes are short alphanumerics; anything else is never sent (D9). */
const ORDER_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Every id compared with a uuid column; anything else would make PostgreSQL throw (D9). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** D12: the order detail endpoint under a configured https base without credentials, else null. */
export function ghnDetailUrl(base: string | undefined): string | null {
  try {
    const url = new URL(base ?? '');
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}/v2/shipping-order/detail`;
  } catch {
    return null;
  }
}

type Ready = { url: string; token: string; order_code: string };

/**
 * FEAT-TRK-02 A2: GHN `trackShipment` (CARRIER-ADAPTER) for the poller. Before any call it reads,
 * in one RepeatableRead transaction, the shipment's own ACTIVE GHN account, the TRACKING_POLL
 * capability decision and the account's current credential version, then opens the token from the
 * vault (D9). The token never leaves this file: the answer is reduced to scans (D10).
 */
export class GhnTrackingSource implements TrackingSource {
  readonly carriers: readonly CarrierCodeEnum[];
  private readonly urls: Map<string, string>;

  constructor(
    private readonly db: Db,
    private readonly registry: Registry,
    private readonly vault: Vault,
    bases: Record<string, string | undefined>,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init)
  ) {
    this.urls = new Map();
    for (const env of ENVIRONMENTS) {
      const url = ghnDetailUrl(bases[env]);
      if (url) this.urls.set(env, url);
    }
    // D12: without an endpoint or a vault key no GHN shipment is scheduled at all.
    this.carriers = this.urls.size > 0 && vault.ready ? ['GHN'] : [];
  }

  static fromEnvironment(db: Db, registry: Registry, vault: Vault) {
    return new GhnTrackingSource(db, registry, vault, {
      sandbox: process.env.GHN_SANDBOX_API_URL,
      production: process.env.GHN_PRODUCTION_API_URL,
    });
  }

  async prepare(target: PollTarget): Promise<PreparedTrack | null> {
    const ready = await this.ready(target);
    return ready ? (signal) => this.call(ready, signal) : null;
  }

  async track(target: PollTarget, signal: AbortSignal): Promise<PollResult> {
    const ready = await this.ready(target);
    return ready ? this.call(ready, signal) : { kind: 'UNAVAILABLE' };
  }

  private async ready(target: PollTarget): Promise<Ready | null> {
    if (target.carrier_code !== 'GHN' || !ORDER_CODE.test(target.tracking_code)) return null;
    // D9: a malformed id is a refusal (6-hour deferral), never a query error (lease retry).
    if (!isUuid(target.merchant_id) || !isUuid(target.carrier_account_id)) return null;
    const merchant_id = target.merchant_id;
    const found = await this.db.$transaction(
      async (tx) => {
        const account = await tx.carrierAccount.findFirst({
          where: {
            merchant_id,
            id: target.carrier_account_id,
            carrier_code: 'GHN',
            status: 'ACTIVE',
            environment: { in: ENVIRONMENTS },
          },
          select: { id: true, environment: true, encrypted_credentials: true },
        });
        if (!account?.environment || !this.urls.has(account.environment)) return null;
        const decision = await this.registry.check(tx, {
          merchant_id,
          account_id: account.id,
          capability: CAPABILITY,
        });
        if (!decision.allowed) return null;
        // D9: a missing or malformed credential pointer is a missing credential.
        if (!isUuid(account.encrypted_credentials)) return null;
        const version = await tx.carrierCredentialVersion.findFirst({
          where: { merchant_id, account_id: account.id, id: account.encrypted_credentials },
          select: { id: true, ciphertext: true },
        });
        return version ? { account, version } : null;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
    if (!found) return null;
    const url = this.urls.get(found.account.environment as string) as string;
    try {
      const address = { merchant_id, account_id: found.account.id, version_id: found.version.id };
      const token = this.vault.open(address, found.version.ciphertext);
      return { url, token, order_code: target.tracking_code };
    } catch {
      // A credential the vault cannot open is unusable; never surface the error (it may quote it).
      return null;
    }
  }

  /**
   * One POST; transport failures are UNAVAILABLE and never echoed (the request holds the token).
   * Redirects are never followed (the token would go elsewhere) and any 3xx, or an opaque redirect
   * (status 0), is INVALID_RESPONSE (D10), not an outage.
   */
  private async call(ready: Ready, signal: AbortSignal): Promise<PollResult> {
    try {
      const res = await this.fetcher(ready.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Token: ready.token },
        body: JSON.stringify({ order_code: ready.order_code }),
        redirect: 'manual',
        signal,
      });
      const refusal =
        res.type === 'opaqueredirect'
          ? { kind: 'INVALID_RESPONSE' as const }
          : refusalOf(res.status);
      if (refusal) {
        await res.body?.cancel().catch(() => undefined);
        return refusal;
      }
      const text = await boundedText(res);
      if (text === null) return { kind: 'INVALID_RESPONSE' };
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return { kind: 'INVALID_RESPONSE' };
      }
      return ghnAnswer(body, ready.order_code);
    } catch {
      return { kind: 'UNAVAILABLE' };
    }
  }
}

/** D10: HTTP status to outcome; null only for 200, whose body is then read (3xx/0: invalid). */
function refusalOf(status: number): PollResult | null {
  if (status === 200) return null;
  if (status === 401 || status === 403) return { kind: 'REJECTED' };
  if (status === 400 || status === 404) return { kind: 'NOT_FOUND' };
  if (status === 429) return { kind: 'RATE_LIMITED' };
  if (status >= 500) return { kind: 'UNAVAILABLE', serverError: true };
  return { kind: 'INVALID_RESPONSE' };
}
