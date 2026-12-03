import type { ShipmentStatusEnum } from '@prisma/client';
import { MAX_POLLED_EVENTS } from './poll-policy';
import type { PolledEvent, PollResult } from './tracking-source';

/** D10: a GHN order detail answer larger than this is refused unread as INVALID_RESPONSE. */
export const MAX_ANSWER_BYTES = 1024 * 1024;

/**
 * D11: GHN raw statuses with exactly one canonical status. Anything else (`picked`,
 * `delivery_fail`, the exception sub-statuses) is reported unmapped (null) and never guessed;
 * FEAT-TRK-03 maps it through versioned mappings in Slice A3.
 */
const GHN_STATUS = new Map<string, ShipmentStatusEnum>([
  ['ready_to_pick', 'PICKING'],
  ['picking', 'PICKING'],
  ['money_collect_picking', 'PICKING'],
  ['storing', 'IN_TRANSIT'],
  ['sorting', 'IN_TRANSIT'],
  ['transporting', 'IN_TRANSIT'],
  ['delivering', 'OUT_FOR_DELIVERY'],
  ['money_collect_delivering', 'OUT_FOR_DELIVERY'],
  ['delivered', 'DELIVERED'],
  ['waiting_to_return', 'RETURNING'],
  ['return', 'RETURNING'],
  ['returned', 'RETURNED'],
  ['cancel', 'CANCELLED'],
  ['lost', 'LOST'],
  ['damage', 'DAMAGED'],
]);

export const ghnStatus = (raw: string): ShipmentStatusEnum | null => GHN_STATUS.get(raw) ?? null;

const invalid: PollResult = { kind: 'INVALID_RESPONSE' };

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-](\d{2}):(\d{2}))$/;

/**
 * UTC milliseconds for an exact calendar year. Date.UTC maps years 0-99 to 1900-1999, which would
 * move a year-0099 scan past the D7 year-2000 cutoff; setUTCFullYear keeps every year as given.
 */
function utcMs(year: number, month0: number, day: number, h = 0, m = 0, s = 0, ms = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month0, day);
  return date.setUTCHours(h, m, s, ms);
}

/**
 * Strict RFC 3339 instant with a real calendar date, second < 60 and offset within ±23:59
 * (Date.parse would turn Feb 30 into Mar 2). Returns null for anything else.
 */
export function rfc3339(value: string): Date | null {
  const m = RFC3339.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const days = new Date(utcMs(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > days) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (m[8] !== 'Z') {
    const [oh, om] = [Number(m[9]), Number(m[10])];
    if (oh > 23 || om > 59) return null;
    offset = (m[8].startsWith('-') ? -1 : 1) * (oh * 60 + om);
  }
  // RFC 3339 allows any number of fractional digits; Date keeps milliseconds, so truncate.
  const millis = Number((m[7] ?? '').slice(0, 3).padEnd(3, '0'));
  const utc = utcMs(year, month - 1, day, hour, minute, second, millis) - offset * 60_000;
  return Number.isFinite(utc) ? new Date(utc) : null;
}

/**
 * D10: the GHN order detail body. It must be `code: 200` for the requested order code; each `log`
 * entry becomes one scan with its raw status and strict RFC 3339 time. One malformed entry makes
 * the whole answer INVALID_RESPONSE (A1 D7 applies the remaining checks). The current status
 * without a log entry carries no scan time, so it is not a scan.
 */
export function ghnAnswer(body: unknown, orderCode: string): PollResult {
  if (field(body, 'code') !== 200) return invalid;
  const data = field(body, 'data');
  if (field(data, 'order_code') !== orderCode) return invalid;
  const log = field(data, 'log');
  if (log === undefined || log === null) return { kind: 'EVENTS', events: [] };
  if (!Array.isArray(log) || log.length > MAX_POLLED_EVENTS) return invalid;
  const events: PolledEvent[] = [];
  for (const entry of log) {
    const raw = field(entry, 'status');
    const when = field(entry, 'updated_date');
    if (typeof raw !== 'string' || typeof when !== 'string') return invalid;
    const occurred_at = rfc3339(when);
    if (!occurred_at) return invalid;
    events.push({ raw_status: raw, status: ghnStatus(raw), occurred_at });
  }
  return { kind: 'EVENTS', events };
}

/**
 * Reads at most `max` bytes of a response body as strict UTF-8. Returns null when the declared or
 * actual size is larger or the bytes are not UTF-8; transport errors propagate to the caller.
 */
export async function boundedText(res: Response, max = MAX_ANSWER_BYTES): Promise<string | null> {
  const declared = res.headers.get('content-length');
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > max) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    return null;
  }
}
