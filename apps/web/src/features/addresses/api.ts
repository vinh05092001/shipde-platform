import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  AddressNormalizeInput,
  AddressNormalizeResponse,
  AddressNormalizeResult,
} from '@shipde/contracts';
import { ADDRESS_FIELDS, MAX_UNIT_LENGTH, type FieldErrors } from './address-state';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface AddressRequestError {
  status?: number;
  correlationId?: string;
  fields: FieldErrors;
}

const FIELD_REASON: Record<string, string> = {
  REQUIRED: 'Trường này là bắt buộc.',
  TOO_LONG: `Tối đa ${MAX_UNIT_LENGTH} ký tự.`,
  INVALID_TYPE: 'Giá trị không hợp lệ.',
};

/** Keeps only safe, known parts of the canonical error envelope; never the server message. */
function toRequestError(status: number | undefined, body: unknown): AddressRequestError {
  const envelope = (body && typeof body === 'object' ? body : {}) as {
    error?: { fields?: unknown };
    meta?: { correlation_id?: unknown };
  };
  const fields: FieldErrors = {};
  const reported = Array.isArray(envelope.error?.fields) ? envelope.error.fields : [];
  for (const entry of reported as { field?: unknown; code?: unknown }[]) {
    const field = ADDRESS_FIELDS.find((name) => name === entry?.field);
    if (field && typeof entry.code === 'string')
      fields[field] = FIELD_REASON[entry.code] ?? FIELD_REASON.INVALID_TYPE;
  }
  const correlationId = envelope.meta?.correlation_id;
  return {
    status,
    correlationId: typeof correlationId === 'string' ? correlationId : undefined,
    fields,
  };
}

/** POST keeps address text out of URLs and access logs (FEAT-ADR-01 D6). */
export async function previewAddress(
  input: AddressNormalizeInput,
  signal?: AbortSignal
): Promise<AddressNormalizeResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_session_ref') : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/addresses/normalize/preview`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw toRequestError(undefined, null);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toRequestError(res.status, body);
  const data = (body as AddressNormalizeResponse | null)?.data;
  if (
    !data ||
    !Array.isArray(data.candidates) ||
    typeof data.reference_version !== 'string' ||
    !data.reference_version
  )
    throw toRequestError(res.status, body);
  const validUnit = (unit: AddressNormalizeResult['candidates'][number]['province']) =>
    unit && typeof unit.code === 'string' && typeof unit.name === 'string';
  const validCandidates = data.candidates.every(
    (candidate) =>
      candidate &&
      validUnit(candidate.province) &&
      (candidate.district === null || validUnit(candidate.district)) &&
      (candidate.ward === null || validUnit(candidate.ward))
  );
  const count = data.candidates.length;
  const validStatus =
    (data.status === 'MATCHED' && count === 1 && data.requires_confirmation === false) ||
    (data.status === 'AMBIGUOUS' && count > 1 && data.requires_confirmation === true) ||
    (data.status === 'NOT_FOUND' && count === 0 && data.requires_confirmation === false);
  if (!validCandidates || !validStatus) throw toRequestError(res.status, body);
  return data;
}

export function isAddressRequestError(error: unknown): error is AddressRequestError {
  return !!error && typeof error === 'object' && 'fields' in error;
}
