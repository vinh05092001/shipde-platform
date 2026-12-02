export const CARRIER_PROBE = Symbol('carrier connection probe');

/** What the provider said, without its body: no token, shop name, phone or address leaves here. */
export type ProbeOutcome =
  | { kind: 'AUTHENTICATED'; shops: string[] }
  | { kind: 'REJECTED' | 'RATE_LIMITED' | 'TIMEOUT' | 'UNAVAILABLE' | 'INVALID_RESPONSE' };

export interface ProbeInput {
  environment: string;
  token: string;
}

export interface CarrierProbe {
  /** False when no provider endpoint is configured for the environment; the test fails closed. */
  canProbe(environment: string): boolean;
  probe(input: ProbeInput, signal: AbortSignal): Promise<ProbeOutcome>;
}

export interface TestResult {
  status: 'SUCCEEDED' | 'FAILED';
  error_code: string | null;
  capabilities: string[];
  /** Account transition from TESTING; null keeps the current state (BR-AVL-02). */
  next: 'ACTIVE' | 'INVALID' | null;
}

const FAILURE: Record<Exclude<ProbeOutcome['kind'], 'AUTHENTICATED'>, string> = {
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
  if (outcome.kind === 'AUTHENTICATED') {
    if (outcome.shops.includes(shopId)) {
      return {
        status: 'SUCCEEDED',
        error_code: null,
        capabilities: ['AUTHENTICATE', 'SHOP_ACCESS'],
        next: 'ACTIVE',
      };
    }
    return {
      status: 'FAILED',
      error_code: 'CARRIER_SHOP_NOT_GRANTED',
      capabilities: ['AUTHENTICATE'],
      next: 'INVALID',
    };
  }
  const next = outcome.kind === 'REJECTED' ? 'INVALID' : null;
  return { status: 'FAILED', error_code: FAILURE[outcome.kind], capabilities: [], next };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * D4: GHN shop listing authenticates the token and discovers the shops it reaches. Base URLs come
 * from configuration only; without an https endpoint the environment cannot be tested.
 */
export class GhnProbe implements CarrierProbe {
  constructor(
    private readonly bases: Record<string, string | undefined>,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init)
  ) {}

  static fromEnvironment() {
    return new GhnProbe({
      sandbox: process.env.GHN_SANDBOX_API_URL,
      production: process.env.GHN_PRODUCTION_API_URL,
    });
  }

  canProbe(environment: string) {
    return /^https:\/\/[^\s/]+/.test(this.bases[environment] ?? '');
  }

  async probe(input: ProbeInput, signal: AbortSignal): Promise<ProbeOutcome> {
    if (!this.canProbe(input.environment)) return { kind: 'UNAVAILABLE' };
    const base = (this.bases[input.environment] as string).replace(/\/+$/, '');
    try {
      const res = await this.fetcher(`${base}/v2/shop/all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Token: input.token },
        body: JSON.stringify({ offset: 0, limit: 200, client_phone: '' }),
        redirect: 'error',
        signal,
      });
      if (res.status === 401 || res.status === 403) return { kind: 'REJECTED' };
      if (res.status === 429) return { kind: 'RATE_LIMITED' };
      if (res.status >= 500) return { kind: 'UNAVAILABLE' };
      if (!res.ok) return { kind: 'INVALID_RESPONSE' };
      const body: unknown = await res.json().catch(() => undefined);
      if (body === undefined && signal.aborted) return { kind: 'TIMEOUT' };
      return shopsOf(body);
    } catch {
      // Never surface the error: it can echo the request, including the token header.
      return { kind: signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE' };
    }
  }
}

function shopsOf(body: unknown): ProbeOutcome {
  const shops = (body as { data?: { shops?: unknown } } | null)?.data?.shops;
  if (!Array.isArray(shops)) return { kind: 'INVALID_RESPONSE' };
  const ids = shops
    .map((shop) => (shop as { _id?: unknown } | null)?._id)
    .filter((id) => typeof id === 'number' || typeof id === 'string')
    .map(String);
  return { kind: 'AUTHENTICATED', shops: ids };
}
