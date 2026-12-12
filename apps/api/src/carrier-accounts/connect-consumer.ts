import { randomUUID } from 'node:crypto';
import { openCarrierToken } from '../ghn/ghn-partner';
import { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import { performance } from 'node:perf_hooks';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { formatStructuredLog, redactSensitiveData } from '@shipde/config';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { PrismaService } from '../prisma/prisma.service';
import {
  CARRIER_PROBE,
  type CarrierProbes,
  accountProbe,
  classify,
  probeOnce,
  type TestResult,
} from './carrier-probe';
import { CarrierVault } from './carrier-vault';
import {
  claimNext,
  ENVIRONMENTS,
  holdClaim,
  MAX_ATTEMPTS,
  type ClaimedConnect,
} from './connect-claim';
import { recordProbeEvidence } from './connection-evidence';
import { PROBE_TIMEOUT_MS } from './connection-test.service';

/** D9: queued connects are picked up within seconds, so the owner sees the outcome promptly. */
export const CONSUME_INTERVAL_MS = 5_000;
/** Requests one run handles at most; each is claimed and leased on its own. */
export const RUN_BATCH = 20;
/** Audit actor of the consumer; it has no user or client correlation id (D9). */
export const CONSUMER_ACTOR = 'system:carrier-connect-consumer';
/** Carriers whose queued connects this consumer claims and probes (connect-claim.ts, test()). */
export const CONSUMED_CARRIERS: readonly string[] = ['GHN', 'GHTK', 'VIETTEL_POST'];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type ConsumeOutcome = { claimed: number; recorded: number; lost: number; failed: number };
/** `ran`: the provider answered this claim's credential; evidence comes only from such a probe. */
type Probed = {
  result: TestResult;
  latency_ms: number | null;
  versionId: string | null;
  ran: boolean;
};

/**
 * Tests each queued connection with its carrier-specific probe and outcome
 * rules, in each API instance. Requests are claimed one at a time with SKIP LOCKED and a lease;
 * only the claim holder may record, so a request gets exactly one outcome and a lost consumer's
 * claim is taken over after the lease.
 */
@Injectable()
export class ConnectQueueConsumer implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CarrierVault) private readonly vault: CarrierVault,
    @Inject(CARRIER_PROBE) private readonly probe: CarrierProbes,
    @Inject(CapabilityRegistry) private readonly capabilities: CapabilityRegistry,
    @Inject(PlatformSettingsRuntime) private readonly settings?: PlatformSettingsRuntime
  ) {}

  /** D9: connect opens for an environment only where this consumer can test it (CAR-02 D1). */
  canService(environment: string, carrierCode = 'GHN') {
    return (
      this.vault.ready &&
      !!accountProbe(this.probe, carrierCode)?.canProbe(environment, carrierCode)
    );
  }

  /**
   * Queue a connect only for a carrier and environment this consumer can authenticate: GHN and
   * Viettel Post through the dispatching probe, GHTK through its own (FEAT-CAR-11/12).
   */
  canServiceCarrier(carrierCode: string, environment: string) {
    return CONSUMED_CARRIERS.includes(carrierCode) && this.canService(environment, carrierCode);
  }

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), CONSUME_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** One scheduled run; a run still going skips the next tick instead of overlapping it. */
  async tick() {
    if (this.running) return undefined;
    this.running = true;
    try {
      return await this.run();
    } catch (error) {
      log('carrier connect consumer run failed', error);
      return undefined;
    } finally {
      this.running = false;
    }
  }

  /** `merchantId` limits a run to one shop (operator reconciliation and isolated tests). */
  async run(options: { merchantId?: string; accountId?: string } = {}): Promise<ConsumeOutcome> {
    const merchant = options.merchantId;
    if (merchant !== undefined && !(typeof merchant === 'string' && UUID.test(merchant)))
      throw new Error('Invalid carrier connect consumer scope: merchantId');
    const out: ConsumeOutcome = { claimed: 0, recorded: 0, lost: 0, failed: 0 };
    const targets = CONSUMED_CARRIERS.flatMap((carrier) =>
      ENVIRONMENTS.filter((env) => this.canService(env, carrier)).map((environment) => ({
        carrier,
        environment,
      }))
    );
    if (targets.length === 0) return out;
    for (let i = 0; i < RUN_BATCH; i++) {
      const token = randomUUID();
      const claim = await claimNext(this.db, targets, token, merchant, options.accountId);
      if (!claim) break;
      out.claimed += 1;
      try {
        if (await this.consume(claim, token)) out.recorded += 1;
        else out.lost += 1;
      } catch (error) {
        // The lease expires and the request is claimed again; other requests carry on.
        log('carrier connect consume failed', error);
        out.failed += 1;
      }
    }
    return out;
  }

  /** Probes outside any transaction, then records under the claim; false when the claim was lost. */
  async consume(claim: ClaimedConnect, token: string): Promise<boolean> {
    const probed = await this.test(claim);
    // READ COMMITTED: the claim check and the account lock see rows committed while waiting.
    return this.db.$transaction((tx) => this.record(tx, claim, token, probed), {
      isolationLevel: 'ReadCommitted',
    });
  }

  private async test(claim: ClaimedConnect): Promise<Probed> {
    const skipped = (): Probed => ({
      result: classify({ kind: 'UNAVAILABLE' }, ''),
      latency_ms: null,
      versionId: null,
      ran: false,
    });
    // A request that keeps losing its consumer is closed instead of probed again (D9).
    if (claim.attempts > MAX_ATTEMPTS) return skipped();
    const { merchant_id, account_id } = claim;
    const account = await this.db.carrierAccount.findFirst({
      where: {
        merchant_id,
        id: account_id,
        carrier_code: claim.carrier_code,
        environment: claim.environment,
      },
      select: { external_account_ref: true },
    });
    const version = await this.db.carrierCredentialVersion.findFirst({
      where: { merchant_id, account_id, version: claim.version },
      select: { id: true, ciphertext: true },
    });
    const probe = accountProbe(this.probe, claim.carrier_code);
    if (!account || !version || !probe?.canProbe(claim.environment, claim.carrier_code))
      return skipped();
    const shopId = account.external_account_ref ?? '';
    const started = performance.now();
    const address = { merchant_id, account_id, version_id: version.id };
    const { result, ran } = await probeOnce(
      probe,
      () =>
        openCarrierToken(
          this.vault,
          address,
          version.ciphertext,
          claim.carrier_code,
          claim.environment,
          this.settings
        ),
      {
        carrierCode: claim.carrier_code,
        environment: claim.environment,
        shopId: shopId || undefined,
      },
      shopId,
      PROBE_TIMEOUT_MS
    );
    const latency_ms = Math.round(performance.now() - started);
    return { result, latency_ms, versionId: version.id, ran };
  }

  /** The A1 record rules (D5, CAR-06 D8) under this claim; the audit carries no user (D9). */
  private async record(
    tx: Prisma.TransactionClient,
    claim: ClaimedConnect,
    token: string,
    probed: Probed
  ): Promise<boolean> {
    if (!(await holdClaim(tx, claim, token))) return false;
    const { merchant_id, account_id } = claim;
    const { next, ...outcome } = probed.result;
    // Only TESTING moves, and only while the tested credential version is still current.
    if (next && probed.versionId) {
      await tx.carrierAccount.updateMany({
        where: {
          merchant_id,
          id: account_id,
          status: 'TESTING',
          encrypted_credentials: probed.versionId,
        },
        data: { status: next },
      });
    }
    const account = await tx.carrierAccount.findFirst({
      where: { merchant_id, id: account_id },
      select: { status: true, environment: true, encrypted_credentials: true },
    });
    const checked_at = new Date();
    await tx.carrierTestRequest.update({
      where: { id: claim.id, merchant_id },
      data: {
        ...outcome,
        latency_ms: probed.latency_ms,
        checked_at,
        account_status: account?.status ?? null,
        claim_token: null,
        lease_until: null,
      },
    });
    // D9.4: evidence only from a probe that ran, for the environment it ran in, while the tested
    // credential is still current (a rotated credential's evidence belongs to its own test).
    if (
      probed.ran &&
      account?.environment === claim.environment &&
      account.encrypted_credentials === probed.versionId
    ) {
      const target = { merchant_id, account_id, environment: account.environment };
      await recordProbeEvidence(
        this.capabilities,
        tx,
        target,
        claim.id,
        checked_at,
        probed.result,
        claim.carrier_code
      );
    }
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: null,
        actor: CONSUMER_ACTOR,
        action: 'carrier.test.completed',
        entity_type: 'carrier_account',
        entity_id: account_id,
        new_value: redactSensitiveData({
          command_id: claim.id,
          operation: 'CONNECT',
          ...outcome,
          latency_ms: probed.latency_ms,
          account_status: account?.status ?? null,
        }) as Prisma.InputJsonObject,
      },
    });
    return true;
  }
}

function log(message: string, error: unknown) {
  // Only the class: driver and adapter errors can quote row values or the credential.
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message,
      metadata: { error: error instanceof Error ? error.constructor.name : 'unknown' },
    })
  );
}
