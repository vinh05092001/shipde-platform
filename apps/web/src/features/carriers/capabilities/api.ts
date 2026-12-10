import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CarrierAccountCapabilities, CarrierCapability } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** The contract default page size (PageSize parameter); a full page means another may follow. */
export const PAGE_SIZE = 50;

/** Every failure is reduced to a kind and a correlation ID; server text is never rendered. */
export type CapabilityFailure = {
  kind: 'forbidden' | 'expired' | 'rejected' | 'unavailable' | 'error';
  /** The HTTP status of an error answer; null for a malformed 200 or a network failure. */
  status: number | null;
  correlationId: string | null;
};

export type CapabilityPage = {
  accounts: CarrierAccountCapabilities[];
  page: number;
  pageSize: number;
};

export type CapabilityResult =
  | ({ ok: true } & CapabilityPage)
  | ({ ok: false } & CapabilityFailure);

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SUPPORT = [
  'SUPPORTED',
  'UNSUPPORTED',
  'PARTNER_CONFIRMATION_REQUIRED',
  'TEMPORARILY_UNAVAILABLE',
];
const LEVELS = ['VERIFIED_OFFICIAL', 'VERIFIED_PARTNER', 'COMMUNITY_INDICATION', 'UNVERIFIED'];
const SOURCES = [
  'CATALOG_DEFAULT',
  'CONNECTION_TEST',
  'CARRIER_CALL',
  'PARTNER_CONFIRMATION',
  'OFFICIAL_DOCUMENTATION',
];

// openapi CarrierCapability.verified_for_account: true only for recorded SUPPORTED evidence.
const VERIFYING_SOURCES = ['CONNECTION_TEST', 'CARRIER_CALL', 'PARTNER_CONFIRMATION'];
const VERIFYING_LEVELS = ['VERIFIED_OFFICIAL', 'VERIFIED_PARTNER'];

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const oneOf = (v: unknown, values: readonly string[]) =>
  typeof v === 'string' && values.includes(v);
const isDate = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isPositiveInt = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;

/** CarrierCapability is a closed schema: a row the UI cannot fully explain is malformed. */
export function isCapability(v: unknown): v is CarrierCapability {
  if (!isObject(v)) return false;
  const catalog = v.source === 'CATALOG_DEFAULT';
  return (
    typeof v.capability === 'string' &&
    CODE.test(v.capability) &&
    oneOf(v.support, SUPPORT) &&
    oneOf(v.evidence_level, LEVELS) &&
    oneOf(v.source, SOURCES) &&
    (v.source_ref === null || typeof v.source_ref === 'string') &&
    // A catalog default is never observed; recorded evidence always has its observation time.
    (catalog ? v.observed_at === null : isDate(v.observed_at)) &&
    typeof v.verified_for_account === 'boolean' &&
    // D4/D10.3: only recorded SUPPORTED evidence at a verified level from an account-level
    // source may verify an account; any other row claiming it is off-contract, not trusted.
    (v.verified_for_account === false ||
      (v.support === 'SUPPORTED' &&
        oneOf(v.source, VERIFYING_SOURCES) &&
        oneOf(v.evidence_level, VERIFYING_LEVELS)))
  );
}

export function isAccountCapabilities(v: unknown): v is CarrierAccountCapabilities {
  return (
    isObject(v) &&
    typeof v.carrier_account_id === 'string' &&
    UUID.test(v.carrier_account_id) &&
    oneOf(v.carrier_code, ['GHN', 'GHTK', 'VIETTEL_POST', 'JT']) &&
    typeof v.alias === 'string' &&
    oneOf(v.environment, ['sandbox', 'production']) &&
    Array.isArray(v.capabilities) &&
    v.capabilities.every(isCapability)
  );
}

function correlationOf(res: Response | null, body: unknown): string | null {
  const meta = isObject(body) ? body.meta : null;
  const fromBody = isObject(meta) ? meta.correlation_id : null;
  const id =
    typeof fromBody === 'string' ? fromBody : (res?.headers.get('x-correlation-id') ?? null);
  return id && SAFE_ID.test(id) ? id : null;
}

function failureKind(status: number): CapabilityFailure['kind'] {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'rejected';
  if (status === 503) return 'unavailable';
  return 'error';
}

/** Decodes a listCarrierCapabilities answer; only an exact, well-formed 200 is data. */
export function decodeCapabilities(res: Response, body: unknown, page: number): CapabilityResult {
  const correlationId = correlationOf(res, body);
  if (!res.ok)
    return { ok: false, kind: failureKind(res.status), status: res.status, correlationId };
  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  if (
    res.status !== 200 ||
    !meta ||
    typeof meta.correlation_id !== 'string' ||
    meta.correlation_id === '' ||
    meta.page !== page ||
    !isPositiveInt(meta.page_size) ||
    !Array.isArray((body as { data?: unknown }).data)
  )
    return { ok: false, kind: 'error', status: null, correlationId };
  const data = (body as { data: unknown[] }).data;
  if (data.length > (meta.page_size as number) || !data.every(isAccountCapabilities))
    return { ok: false, kind: 'error', status: null, correlationId };
  return {
    ok: true,
    accounts: data as CarrierAccountCapabilities[],
    page,
    pageSize: meta.page_size as number,
  };
}

/** Read-only GET; nothing changes on the server, so every failure may simply be retried. */
export async function listCapabilities(
  token: string | null,
  page: number
): Promise<CapabilityResult> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-capabilities?page=${page}&page_size=${PAGE_SIZE}`,
      { headers, cache: 'no-store' }
    );
  } catch {
    return { ok: false, kind: 'error', status: null, correlationId: null };
  }
  const body: unknown = await res.json().catch(() => null);
  return decodeCapabilities(res, body, page);
}
