import { sessionFetch as fetch } from '@/lib/session-transport';
import { decodeDraft } from './draft-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Order content the API copies into a draft (D6); a 400 names which of them the order lacks. */
export const ORDER_DRAFT_FIELDS = [
  'weight_gram',
  'length_cm',
  'width_cm',
  'height_cm',
  'declared_value_vnd',
  'cod_vnd',
  'fee_payer',
  'note',
] as const;
export type OrderDraftField = (typeof ORDER_DRAFT_FIELDS)[number];

/**
 * `created` is a new draft or the replay of this key; `existing` is the open draft the order
 * already has (409 SHIPMENT_DRAFT_EXISTS with its draft_id). Both open the draft screen.
 */
export type OrderDraftResult = { kind: 'created' | 'existing'; draftId: string };

/** Decided from the status line and the closed contract facts only; server text is never shown. */
export type OrderDraftFailure =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'unavailable';

export class OrderDraftError extends Error {
  constructor(
    readonly kind: OrderDraftFailure,
    readonly correlationId: string | null,
    readonly fields: OrderDraftField[] = []
  ) {
    super(kind);
    this.name = 'OrderDraftError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** 38 characters from the CSPRNG (16–128 allowed, D4); works outside secure contexts. */
export function newOrderDraftKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `shp01-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

const KIND_BY_STATUS: Record<number, OrderDraftFailure> = {
  400: 'rejected',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
};

/**
 * POST createShipmentDraft for one source order with only `source_order_id`, so the draft content
 * is copied from the order (D6). One key per attempt lineage: a retry with the same key replays
 * the draft instead of creating a second one (D4). Any answer that is not a proven create, a
 * proven existing draft or a settled refusal is `unavailable` and may be retried with the key.
 */
export async function createDraftForOrder(
  token: string | null,
  orderId: string,
  key: string
): Promise<OrderDraftResult> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/shipment-drafts`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ source_order_id: orderId }),
    });
  } catch {
    throw new OrderDraftError('unavailable', null);
  }
  const body: unknown = await res.json().catch(() => null);
  const cid = correlationOf(body, res);
  if (res.status === 201) {
    const id = isRecord(body) && isRecord(body.data) ? body.data.id : null;
    const draft = typeof id === 'string' && UUID.test(id) ? decodeDraft(body, id) : null;
    if (!draft || draft.source_order_id.toLowerCase() !== orderId.toLowerCase())
      throw new OrderDraftError('unavailable', cid);
    return { kind: 'created', draftId: draft.id };
  }
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (res.status === 409) {
    // Without draft_id (a lost insert race) a retry with the same key replays or names it.
    const existing = error?.code === 'SHIPMENT_DRAFT_EXISTS' ? error.draft_id : null;
    if (typeof existing === 'string' && UUID.test(existing))
      return { kind: 'existing', draftId: existing };
    throw new OrderDraftError('unavailable', cid);
  }
  const kind = KIND_BY_STATUS[res.status] ?? 'unavailable';
  const list: unknown[] = Array.isArray(error?.fields) ? error.fields : [];
  const fields = list
    .map((f) => (isRecord(f) && typeof f.field === 'string' ? f.field : ''))
    .filter((f): f is OrderDraftField => ORDER_DRAFT_FIELDS.some((k) => k === f));
  throw new OrderDraftError(kind, cid, kind === 'rejected' ? [...new Set(fields)] : []);
}
