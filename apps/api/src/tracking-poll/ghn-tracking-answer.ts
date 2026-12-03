import type { ShipmentStatusEnum } from '@prisma/client';
import { MAX_POLLED_EVENTS } from './poll-policy';
import { rfc3339 } from './rfc3339';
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

/**
 * D10: the GHN order detail body. It must be `code: 200` for the requested order code; each `log`
 * entry becomes one scan with its raw status and RFC 3339 §5.6 date-time. One malformed entry makes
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
