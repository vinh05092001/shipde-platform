import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentLabelPrintItem } from '@shipde/contracts';
import { isTimestamp } from '../tracking/timestamp';
import { decodeLabel, decodeNoLabel, hasKeys, isRecord, type NoLabelReason } from './label-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const PAPER_SIZES = ['A6', 'A5', 'A4', 'K80'] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];
const SOURCES = ['REQUEST', 'WAREHOUSE', 'DEFAULT'];
export const MAX_PRINT_IDS = 50;

export type PrintFailureKind =
  /** 401: the session that asked is no longer valid. */
  | 'session'
  /** The stored session changed (another tab signed in or out): the answer is not shown. */
  | 'session_changed'
  | 'forbidden'
  /** 404 for the shipment at `index` (unknown, foreign or out of scope). */
  | 'not_found'
  /** 409 LABEL_NOT_AVAILABLE for the shipment at `index`, with its reason. */
  | 'no_label'
  /** 409 PRINT_IN_PROGRESS: a concurrent print took the number; retryable. */
  | 'in_progress'
  /** Any other 409, shown by its envelope code only. */
  | 'conflict'
  /** 400/413: the selection was refused as invalid. */
  | 'invalid'
  /** Network, 5xx, any other status or an answer outside the contract; may have been recorded. */
  | 'unavailable';

export class PrintError extends Error {
  constructor(
    readonly kind: PrintFailureKind,
    readonly correlationId: string | null = null,
    readonly detail: { index?: number; reason?: NoLabelReason; code?: string } = {}
  ) {
    super(kind);
    this.name = 'PrintError';
  }
}

export interface PrintRead {
  items: ShipmentLabelPrintItem[];
  printedAt: string;
  correlationId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * D7.2: the `ids` query as the request's shipment ids, trimmed, de-duplicated case-insensitively in
 * first-seen order; null when empty, over 50 or holding anything but UUIDs (nothing is sent).
 */
export function parseShipmentIds(raw: string | null | undefined): string[] | null {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of (raw ?? '').split(',')) {
    const id = part.trim();
    if (id === '') continue;
    if (!UUID.test(id)) return null;
    if (seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    ids.push(id);
  }
  return ids.length > 0 && ids.length <= MAX_PRINT_IDS ? ids : null;
}

const ITEM_KEYS = [
  'shipment_id',
  'print_number',
  'reprint',
  'paper_size',
  'paper_size_source',
  'dpi',
  'printer_name',
  'label',
];

function decodeItem(v: unknown, shipmentId: string): ShipmentLabelPrintItem | null {
  if (!hasKeys(v, ITEM_KEYS)) return null;
  const n = v.print_number;
  const valid =
    typeof v.shipment_id === 'string' &&
    v.shipment_id.toLowerCase() === shipmentId.toLowerCase() &&
    Number.isSafeInteger(n) &&
    (n as number) >= 1 &&
    v.reprint === (n as number) > 1 &&
    PAPER_SIZES.includes(v.paper_size as PaperSize) &&
    SOURCES.includes(v.paper_size_source as string) &&
    (v.dpi === 203 || v.dpi === 300) &&
    (v.printer_name === null || typeof v.printer_name === 'string') &&
    decodeLabel(v.label, shipmentId) !== null;
  return valid ? (v as unknown as ShipmentLabelPrintItem) : null;
}

/** D7.4: `ShipmentLabelPrintResponse`, one closed item per id sent, in the order sent. */
export function decodePrintResponse(body: unknown, ids: readonly string[]): PrintRead | null {
  if (!hasKeys(body, ['data', 'meta']) || !hasKeys(body.data, ['items'])) return null;
  if (!hasKeys(body.meta, ['correlation_id', 'printed_at'])) return null;
  const { correlation_id: correlationId, printed_at: printedAt } = body.meta;
  if (typeof correlationId !== 'string' || correlationId === '') return null;
  if (!isTimestamp(printedAt)) return null;
  const raw = body.data.items;
  if (!Array.isArray(raw) || raw.length !== ids.length) return null;
  const items = raw.map((item, i) => decodeItem(item, ids[i]));
  if (items.some((item) => item === null)) return null;
  return { items: items as ShipmentLabelPrintItem[], printedAt, correlationId };
}

const ID_FIELD = /^shipment_ids\[(\d+)\](?:\.(.+))?$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** D7.5: a refusal decided on the status and the envelope code; server text is never taken. */
export function decodePrintFailure(
  status: number,
  body: unknown,
  ids: readonly string[],
  header: string | null
): PrintError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  const cid =
    meta && typeof meta.correlation_id === 'string' && meta.correlation_id !== ''
      ? meta.correlation_id
      : header;
  const code = typeof error?.code === 'string' && CODE.test(error.code) ? error.code : null;
  const first: unknown = Array.isArray(error?.fields) ? error.fields[0] : null;
  const match = isRecord(first) && typeof first.field === 'string' && ID_FIELD.exec(first.field);
  const index = match && Number(match[1]) < ids.length ? Number(match[1]) : undefined;
  if (status === 400 || status === 413) return new PrintError('invalid', cid);
  if (status === 404) return new PrintError('not_found', cid, { index });
  if (status !== 409) return new PrintError('unavailable', cid);
  if (code === 'PRINT_IN_PROGRESS') return new PrintError('in_progress', cid);
  if (code === 'LABEL_NOT_AVAILABLE') {
    // The single-label reason table applies to the field after the shipment's position.
    const fields = match && isRecord(first) ? [{ ...first, field: match[2] ?? '' }] : [];
    const { reason } = decodeNoLabel({ error: { code, fields } });
    return new PrintError('no_label', cid, { index, reason });
  }
  return new PrintError('conflict', cid, { code: code ?? undefined });
}

/**
 * POST /api/v1/shipments/labels/print. 401 and 403 are decided on the status line before any body is
 * read; other refusals read the envelope only for its code, field position and lookup code.
 */
export async function printLabels(
  token: string,
  ids: readonly string[],
  paperSize: PaperSize | null,
  signal: AbortSignal
): Promise<PrintRead> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/shipments/labels/print`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        paperSize ? { shipment_ids: ids, paper_size: paperSize } : { shipment_ids: ids }
      ),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new PrintError('unavailable');
  }
  const header = response.headers.get('x-correlation-id');
  if (response.status === 401) throw new PrintError('session', header);
  if (response.status === 403) throw new PrintError('forbidden', header);
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (response.status !== 200) throw decodePrintFailure(response.status, body, ids, header);
  const read = decodePrintResponse(body, ids);
  if (!read) throw new PrintError('unavailable', header);
  return read;
}
