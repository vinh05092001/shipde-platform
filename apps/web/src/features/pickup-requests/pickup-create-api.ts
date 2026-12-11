import { sessionFetch as fetch } from '@/lib/session-transport';
import type { PickupRequest } from '@shipde/contracts';
import { type Answer, decodeRequest } from '../pickup-handover/handover-api';
import { isDate } from './pickup-list-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 20_000;
const MAX_SHIPMENTS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DAY_MS = 86_400_000;

export type Shift = PickupRequest['shift'];
export const SHIFTS: readonly Shift[] = ['MORNING', 'AFTERNOON', 'EVENING'];

export interface CreateInput {
  ids: string[];
  date: string;
  shift: Shift;
}

export type CreateFailure =
  | 'expired'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'not_allowed'
  | 'already_requested'
  | 'idempotency_conflict'
  | 'unavailable';

/** A refused field from the error envelope: its name and code only, never its message (D18). */
export interface Refusal {
  field: string;
  code: string;
}

/** Carries a kind, the refused fields and a lookup code only; server text is never shown (D18). */
export class CreateError extends Error {
  constructor(
    readonly kind: CreateFailure,
    readonly correlationId: string | null,
    readonly refusals: Refusal[] = []
  ) {
    super(kind);
    this.name = 'CreateError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * D16: the shipment ids of the box, one per line or comma separated. Repeats are dropped; any
 * non-UUID entry, none at all or more than 100 is null.
 */
export function parseIds(raw: string): string[] | null {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    if (part === '') continue;
    if (!UUID.test(part)) return null;
    if (seen.has(part.toLowerCase())) continue;
    seen.add(part.toLowerCase());
    ids.push(part);
  }
  return ids.length > 0 && ids.length <= MAX_SHIPMENTS ? ids : null;
}

/** D3/D16: the seven bookable dates in Vietnam, from `today`. */
export function bookableDates(today: string): string[] {
  if (!isDate(today)) return [];
  const start = Date.parse(`${today}T00:00:00.000Z`);
  return Array.from({ length: 7 }, (_, i) =>
    new Date(start + i * DAY_MS).toISOString().slice(0, 10)
  );
}

/** D17: the same shipments (in any order and case), date and shift reuse the held key. */
export function sameInput(a: CreateInput, b: CreateInput): boolean {
  const norm = (ids: string[]) => ids.map((id) => id.toLowerCase()).sort();
  const [x, y] = [norm(a.ids), norm(b.ids)];
  return (
    a.date === b.date &&
    a.shift === b.shift &&
    x.length === y.length &&
    x.every((id, i) => id === y[i])
  );
}

/** D16: only the recorded REQUESTED request for exactly the sent shipments, date and shift counts. */
export function decodeCreated(body: unknown, input: CreateInput): Answer<PickupRequest> | null {
  const id = isRecord(body) && isRecord(body.data) ? body.data.id : null;
  const answer = decodeRequest(body, typeof id === 'string' ? id : '');
  if (!answer || answer.data.status !== 'REQUESTED') return null;
  const { shipment_ids, pickup_date, shift } = answer.data;
  return sameInput(input, { ids: shipment_ids, date: pickup_date, shift }) ? answer : null;
}

const CONFLICTS: Record<string, CreateFailure> = {
  PICKUP_NOT_ALLOWED: 'not_allowed',
  PICKUP_ALREADY_REQUESTED: 'already_requested',
  IDEMPOTENCY_CONFLICT: 'idempotency_conflict',
};
const KIND_BY_STATUS: Record<number, CreateFailure> = {
  400: 'invalid',
  401: 'expired',
  403: 'forbidden',
  404: 'not_found',
  413: 'invalid',
};

/** The failure an error answer stands for: by status line, 409 by its code. */
export function failureOf(status: number, body: unknown): CreateFailure {
  if (status === 409) {
    const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
    return (typeof code === 'string' && CONFLICTS[code]) || 'unavailable';
  }
  return KIND_BY_STATUS[status] ?? 'unavailable';
}

/** D17: only an answer that may have recorded something, or a 401, keeps the held key. */
export const keepsKey = (kind: CreateFailure) => kind === 'unavailable' || kind === 'expired';

function refusalsOf(body: unknown): Refusal[] {
  const fields = isRecord(body) && isRecord(body.error) ? body.error.fields : null;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((f: unknown) =>
    isRecord(f) && typeof f.field === 'string' && typeof f.code === 'string'
      ? [{ field: f.field, code: f.code }]
      : []
  );
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export interface CreateCall {
  token: string;
  onExpired: () => void;
  signal: AbortSignal;
}

/** createPickupRequest with the held key (D17); 201 decoded by `decodeCreated` or a CreateError. */
export async function createRequest(
  c: CreateCall,
  key: string,
  input: CreateInput
): Promise<Answer<PickupRequest>> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/pickup-requests`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${c.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        shipment_ids: input.ids,
        pickup_date: input.date,
        shift: input.shift,
      }),
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (c.signal.aborted) throw error;
    throw new CreateError('unavailable', null);
  }
  if (res.status === 401) c.onExpired();
  const body: unknown = await res.json().catch(() => null);
  if (c.signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (res.status !== 201)
    throw new CreateError(failureOf(res.status, body), correlationOf(body, res), refusalsOf(body));
  const decoded = decodeCreated(body, input);
  if (!decoded) throw new CreateError('unavailable', correlationOf(body, res));
  return decoded;
}
