import { boundedText } from '../tracking-poll/ghn-tracking-answer';

export const CARRIER_PROBE = Symbol('carrier connection probe');

/** What the provider said, without its body: no token, shop name, phone or address leaves here. */
export type ProbeOutcome =
  | { kind: 'ACCOUNT_VERIFIED' }
  | { kind: 'AUTHENTICATED'; shops: string[]; truncated?: boolean; pickupDistrict?: number }
  | { kind: 'TOKEN_AUTHENTICATED' }
  | { kind: 'REJECTED' | 'RATE_LIMITED' | 'TIMEOUT' | 'UNAVAILABLE' | 'INVALID_RESPONSE' };

export interface ProbeInput {
  carrierCode?: string;
  environment: string;
  token: string;
  /** Declared GHN shop; paging stops once it is found. */
  shopId?: string;
  /** GHN checks support consent immediately before each shop-list request. */
  beforeRequest?: () => Promise<void>;
}

export interface CarrierProbes extends CarrierProbe {
  ghtk?: CarrierProbe;
}

/**
 * GHN, J&T and Viettel Post share the dispatching probe (it routes on `carrierCode`, so callers
 * pass it to `canProbe` and `probe`); GHTK has its own. FEAT-CAR-12: Viettel Post routes through
 * the dispatcher, whose `canProbe(environment, 'VIETTEL_POST')` is true only with a live VTP client.
 */
export function accountProbe(probes: CarrierProbes, carrier: string): CarrierProbe | undefined {
  if (carrier === 'GHTK') return probes.ghtk;
  if (carrier === 'GHN' || carrier === 'VIETTEL_POST') return probes;
  return carrier === 'JT' && probes.supportsJt ? probes : undefined;
}

/** The carriers a connection test may select: GHN always, J&T and GHTK only when wired. */
export function testableCarriers(probes: CarrierProbes): Array<'GHN' | 'JT' | 'GHTK'> {
  return [
    'GHN',
    ...(probes.supportsJt ? (['JT'] as const) : []),
    ...(probes.ghtk ? (['GHTK'] as const) : []),
  ];
}

export interface CarrierProbe {
  readonly configurationError?: string;
  /** False when no provider endpoint is configured for the environment; the test fails closed. */
  canProbe(environment: string, carrierCode?: string): boolean;
  supportsJt?: boolean;
  jtCertificationPending?: boolean;
  probe(input: ProbeInput, signal: AbortSignal): Promise<ProbeOutcome>;
}

export interface TestResult {
  status: 'SUCCEEDED' | 'FAILED';
  error_code: string | null;
  capabilities: string[];
  /** Account transition from TESTING; null keeps the current state (BR-AVL-02). */
  next: 'ACTIVE' | 'INVALID' | null;
}

const FAILURE: Record<
  Exclude<ProbeOutcome['kind'], 'AUTHENTICATED' | 'ACCOUNT_VERIFIED' | 'TOKEN_AUTHENTICATED'>,
  string
> = {
  REJECTED: 'CARRIER_AUTH_REQUIRED',
  RATE_LIMITED: 'CARRIER_RATE_LIMITED',
  TIMEOUT: 'CARRIER_TIMEOUT',
  UNAVAILABLE: 'CARRIER_UNAVAILABLE',
  INVALID_RESPONSE: 'CARRIER_RESPONSE_INVALID',
};

/**
 * D3: only what the probe exercised is granted. A token that authenticates but does not reach the
 * declared GHN shop is invalid for this account; transient failures never invalidate it.
 */
export function classify(outcome: ProbeOutcome, shopId: string): TestResult {
  if (outcome.kind === 'ACCOUNT_VERIFIED')
    return {
      status: 'SUCCEEDED',
      error_code: null,
      capabilities: ['AUTHENTICATE', 'SHOP_ACCESS'],
      next: 'ACTIVE',
    };
  if (outcome.kind === 'TOKEN_AUTHENTICATED') {
    return {
      status: 'SUCCEEDED',
      error_code: null,
      capabilities: ['AUTHENTICATE'],
      next: 'ACTIVE',
    };
  }
  if (outcome.kind === 'AUTHENTICATED') {
    if (shopId && outcome.shops.includes(shopId)) {
      return {
        status: 'SUCCEEDED',
        error_code: null,
        capabilities: ['AUTHENTICATE', 'SHOP_ACCESS'],
        next: 'ACTIVE',
      };
    }
    // A list cut at the page bound proves nothing about the declared shop: keep the state.
    return {
      status: 'FAILED',
      error_code: outcome.truncated ? 'CARRIER_SHOP_UNVERIFIED' : 'CARRIER_SHOP_NOT_GRANTED',
      capabilities: ['AUTHENTICATE'],
      next: outcome.truncated ? null : 'INVALID',
    };
  }
  const next = outcome.kind === 'REJECTED' ? 'INVALID' : null;
  return { status: 'FAILED', error_code: FAILURE[outcome.kind], capabilities: [], next };
}

/** A classified test; `ran` is false when the provider was never asked (credential not opened). */
export type ProbeRun = { result: TestResult; ran: boolean };

/**
 * Opens the credential and probes once. A credential this instance cannot open (vault key mismatch)
 * or a probe that throws records CARRIER_UNAVAILABLE with `ran: false`, so no capability evidence is
 * written from it (CAR-04 D9.4, CAR-06 D8): only a provider answer can change what is verified.
 */
export async function probeOnce(
  probe: CarrierProbe,
  open: () => string | Promise<string>,
  input: Omit<ProbeInput, 'token'>,
  declaredShop: string,
  timeoutMs: number
): Promise<ProbeRun> {
  try {
    const token = await open();
    const outcome = await probe.probe({ ...input, token }, AbortSignal.timeout(timeoutMs));
    return { result: classify(outcome, declaredShop), ran: true };
  } catch {
    return { result: classify({ kind: 'UNAVAILABLE' }, ''), ran: false };
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const SHOP_PAGE_SIZE = 200;
export const SHOP_MAX_PAGES = 5;

/**
 * D4: GHN shop listing authenticates the token and discovers the shops it reaches. Base URLs come
 * from configuration only; without a valid https endpoint the environment cannot be tested.
 */
export class GhnProbe implements CarrierProbe {
  constructor(
    private readonly bases: Record<string, string | undefined>,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
    private readonly shopMethod: 'GET' | 'POST' = 'POST'
  ) {}

  static fromEnvironment() {
    return new GhnProbe({
      sandbox: process.env.GHN_SANDBOX_API_URL,
      production: process.env.GHN_PRODUCTION_API_URL,
    });
  }

  private endpoint(environment: string) {
    try {
      const url = new URL(this.bases[environment] ?? '');
      if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}/v2/shop/all`;
    } catch {
      return null;
    }
  }

  canProbe(environment: string) {
    return this.endpoint(environment) !== null;
  }

  async probe(
    input: ProbeInput,
    signal: AbortSignal,
    canSend?: () => boolean
  ): Promise<ProbeOutcome> {
    const url = this.endpoint(input.environment);
    if (!url) return { kind: 'UNAVAILABLE' };
    const shops: string[] = [];
    try {
      for (let page = 0; page < SHOP_MAX_PAGES; page++) {
        if (input.beforeRequest) {
          await input.beforeRequest();
          signal.throwIfAborted();
        }
        if (canSend && !canSend()) return { kind: 'UNAVAILABLE' };
        const outcome = await this.page(
          url,
          input.token,
          page * SHOP_PAGE_SIZE,
          signal,
          input.shopId
        );
        if (outcome.kind !== 'AUTHENTICATED') return outcome;
        shops.push(...outcome.shops);
        const found = input.shopId !== undefined && outcome.shops.includes(input.shopId);
        if (found || outcome.shops.length < SHOP_PAGE_SIZE) return { ...outcome, shops };
      }
      return { kind: 'AUTHENTICATED', shops, truncated: true };
    } catch {
      // Never surface the error: it can echo the request, including the token header.
      return { kind: signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE' };
    }
  }

  /** Transport and body-stream failures throw to the caller; only unparseable JSON is invalid. */
  private async page(
    url: string,
    token: string,
    offset: number,
    signal: AbortSignal,
    selected?: string
  ) {
    const get = this.shopMethod === 'GET';
    const res = await this.fetcher(get ? `${url}?offset=${offset}&limit=${SHOP_PAGE_SIZE}` : url, {
      method: this.shopMethod,
      headers: { 'Content-Type': 'application/json', Token: token },
      body: get ? undefined : JSON.stringify({ offset, limit: SHOP_PAGE_SIZE, client_phone: '' }),
      redirect: 'error',
      signal,
    });
    if (res.status === 401 || res.status === 403) return { kind: 'REJECTED' } as const;
    if (res.status === 429) return { kind: 'RATE_LIMITED' } as const;
    if (res.status >= 500) return { kind: 'UNAVAILABLE' } as const;
    if (!res.ok) return { kind: 'INVALID_RESPONSE' } as const;
    const text = await boundedText(res);
    if (!text) return { kind: 'INVALID_RESPONSE' } as const;
    try {
      return shopsOf(JSON.parse(text, exactShopIds), selected);
    } catch {
      return { kind: 'INVALID_RESPONSE' } as const;
    }
  }
}

const CANONICAL_ID = /^[1-9][0-9]*$/;

/**
 * JSON.parse rounds numbers (12345.0000000000001 becomes 12345), so a numeric `_id` is checked on
 * its source token (Node >= 21 reviver context) and poisoned with NaN unless it is a canonical
 * integer; a missing source fails closed the same way.
 */
function exactShopIds(key: string, value: unknown, context?: { source?: string }) {
  if (key !== '_id' || typeof value !== 'number') return value;
  return context?.source !== undefined && CANONICAL_ID.test(context.source) ? value : Number.NaN;
}

/**
 * Every entry must carry a canonical shop ID; one malformed entry makes the whole response invalid.
 * Integers beyond 2^53 cannot be represented exactly, so unsafe numbers are rejected, never matched.
 */
function shopsOf(body: unknown, selected?: string): ProbeOutcome {
  const shops = (body as { data?: { shops?: unknown } } | null)?.data?.shops;
  if ((body as { code?: unknown } | null)?.code !== 200 || !Array.isArray(shops))
    return { kind: 'INVALID_RESPONSE' };
  const ids: string[] = [];
  let pickupDistrict: number | undefined;
  for (const shop of shops) {
    const id = canonicalShopId((shop as { _id?: unknown } | null)?._id);
    if (id === undefined) return { kind: 'INVALID_RESPONSE' };
    ids.push(id);
    if (id === selected && Number.isSafeInteger(shop.district_id) && shop.district_id > 0)
      pickupDistrict = shop.district_id;
  }
  return { kind: 'AUTHENTICATED', shops: ids, ...(pickupDistrict && { pickupDistrict }) };
}

function canonicalShopId(id: unknown): string | undefined {
  if (typeof id === 'string') return CANONICAL_ID.test(id) ? id : undefined;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
  return undefined;
}
