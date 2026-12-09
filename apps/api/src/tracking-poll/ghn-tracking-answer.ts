import { MAX_POLLED_EVENTS } from './poll-policy';
import { rfc3339 } from './rfc3339';
import type { PolledEvent, PollResult } from './tracking-source';

/** D10: a GHN order detail answer larger than this is refused unread as INVALID_RESPONSE. */
export const MAX_ANSWER_BYTES = 1024 * 1024;

const invalid: PollResult = { kind: 'INVALID_RESPONSE' };

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * D10: the GHN order detail body. It must be `code: 200` for the requested order code; each `log`
 * entry becomes one scan with its raw status and RFC 3339 §5.6 date-time; the FEAT-TRK-03 version
 * maps it (A3 D18, superseding the D11 table). One malformed entry makes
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
    events.push({ raw_status: raw, occurred_at });
  }
  return { kind: 'EVENTS', events };
}

/**
 * Reads at most `max` bytes of a response body as strict UTF-8. Returns null when the declared or
 * actual size is larger or the bytes are not UTF-8; transport errors propagate to the caller.
 */
export async function boundedText(res: Response, max = MAX_ANSWER_BYTES): Promise<string | null> {
  const bytes = await boundedBytes(res, max);
  if (!bytes) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export async function boundedBytes(res: Response, max: number): Promise<Buffer | null> {
  const declared = res.headers.get('content-length');
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > max) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return Buffer.alloc(0);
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
  return Buffer.concat(chunks, size);
}
