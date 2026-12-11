import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type TrackingReconciliationResponse =
  components['schemas']['TrackingReconciliationResponse'];
export type TrackingReconciliationResult = TrackingReconciliationResponse['data'];
export type TrackingPollOutcomes = TrackingReconciliationResult['outcomes'];

export type TrackingReconcileApiResult =
  | { ok: true; data: TrackingReconciliationResult; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | { ok: false; kind: 'not_found'; code: string | null; correlationId: string | null }
  | {
      ok: false;
      kind: 'unavailable' | 'validation' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const POLL_OUTCOME_KEYS = [
  'SUCCEEDED',
  'FINAL',
  'SKIPPED',
  'NOT_FOUND',
  'REJECTED',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'INVALID_RESPONSE',
  'TIMEOUT',
  'DEFERRED',
] as const;

export type PollOutcomeKey = (typeof POLL_OUTCOME_KEYS)[number];

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function validateMerchantIdInput(merchantId: string): string | null {
  if (!isUuidString(merchantId.trim())) {
    return 'Mã cửa hàng không hợp lệ. Hãy sao chép đúng mã từ danh sách cửa hàng.';
  }
  return null;
}

export function decodeOutcomes(raw: unknown): TrackingPollOutcomes {
  if (!isObject(raw)) throw new Error('invalid outcomes object');
  const allowed = new Set<string>(POLL_OUTCOME_KEYS);
  const out: TrackingPollOutcomes = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!allowed.has(key) || !isNonNegInt(val)) {
      throw new Error(`invalid outcome count for ${key}`);
    }
    out[key as PollOutcomeKey] = val;
  }
  return out;
}

export function decodeTrackingReconciliation(raw: unknown): TrackingReconciliationResult {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'merchant_id',
      'run_id',
      'expedited',
      'seeded',
      'claimed',
      'stored',
      'unmapped',
      'lost',
      'outcomes',
    ]) ||
    !isUuidString(raw.merchant_id) ||
    !isUuidString(raw.run_id) ||
    !isNonNegInt(raw.expedited) ||
    !isNonNegInt(raw.seeded) ||
    !isNonNegInt(raw.claimed) ||
    !isNonNegInt(raw.stored) ||
    !isNonNegInt(raw.unmapped) ||
    !isNonNegInt(raw.lost)
  ) {
    throw new Error('invalid tracking reconciliation result');
  }
  return {
    merchant_id: raw.merchant_id,
    run_id: raw.run_id,
    expedited: raw.expedited,
    seeded: raw.seeded,
    claimed: raw.claimed,
    stored: raw.stored,
    unmapped: raw.unmapped,
    lost: raw.lost,
    outcomes: decodeOutcomes(raw.outcomes),
  };
}

/**
 * FEAT-TRK-02 D14: body-free POST — omit Content-Type and body.
 */
export async function reconcileShopTracking(
  token: string,
  merchantId: string,
  signal?: AbortSignal
): Promise<TrackingReconcileApiResult> {
  const url = `${API_BASE}/api/v1/admin/shops/${encodeURIComponent(merchantId)}/tracking-reconciliation`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: null };
    }

    if (response.ok) {
      if (
        !isObject(body) ||
        !closed(body, ['data', 'meta']) ||
        !isObject(body.meta) ||
        !closed(body.meta, ['correlation_id']) ||
        typeof body.meta.correlation_id !== 'string'
      ) {
        return { ok: false, kind: 'server', code: null, correlationId: null };
      }
      const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
      try {
        return { ok: true, data: decodeTrackingReconciliation(body.data), correlationId: cid };
      } catch {
        return { ok: false, kind: 'server', code: null, correlationId: cid };
      }
    }

    const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
    const err = isObject(body) && isObject(body.error) ? body.error : null;
    const correlationId =
      meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
        ? meta.correlation_id
        : null;
    const code = err && typeof err.code === 'string' ? err.code : null;

    if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
    if (response.status === 403) return { ok: false, kind: 'forbidden', code, correlationId };
    if (response.status === 404) return { ok: false, kind: 'not_found', code, correlationId };
    if (response.status === 409) return { ok: false, kind: 'unavailable', code, correlationId };
    if (response.status === 400) return { ok: false, kind: 'validation', code, correlationId };
    return { ok: false, kind: 'server', code, correlationId };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}
