import type { CarrierCodeEnum } from '@prisma/client';
import { rfc3339 } from '../tracking-poll/rfc3339';
import type { PolledEvent } from '../tracking-poll/tracking-source';

/**
 * FEAT-TRK-01 processing slice: what one carrier status callback says, in the vocabulary the
 * tracking poll already uses (a waybill code plus raw-status scans). The FEAT-TRK-03 mapping
 * version decides the canonical status, never the adapter, exactly as for polled scans.
 */
export type WebhookScans = { kind: 'SCANS'; trackingCode: string; events: PolledEvent[] };
export type ParsedWebhook =
  | WebhookScans
  /** No payload adapter for this carrier yet: the delivery is kept and marked UNMAPPED. */
  | { kind: 'NO_ADAPTER' }
  /** The body is not the carrier's callback shape: permanent, retrying cannot help. */
  | { kind: 'INVALID_PAYLOAD' };

const MAX_TRACKING_CODE = 128;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** `shipments.tracking_code` is stored upper-case without whitespace. */
function normalizeTrackingCode(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value) ||
    /[\uD800-\uDFFF]/u.test(value)
  )
    return null;
  const code = value.replace(/\s+/g, '').toUpperCase();
  return code.length >= 1 && code.length <= MAX_TRACKING_CODE ? code : null;
}

/** A raw status as a string key: GHTK sends a number, the crosswalk stores its decimal text. */
function rawStatus(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return null;
}

function scans(code: unknown, status: unknown, at: unknown): ParsedWebhook {
  const trackingCode = normalizeTrackingCode(code);
  const raw = typeof status === 'string' ? status : null;
  const occurred_at = typeof at === 'string' ? rfc3339(at) : null;
  if (!trackingCode || raw === null || !occurred_at) return { kind: 'INVALID_PAYLOAD' };
  return { kind: 'SCANS', trackingCode, events: [{ raw_status: raw, occurred_at }] };
}

/**
 * Per-carrier callback readers. GHN posts `OrderCode`, `Status` (the same raw values its order
 * detail `log` carries) and `Time` (RFC 3339). GHTK posts `label_id`, numeric `status_id` and
 * `action_time` (an explicit offset or Vietnam local wall time). Any other carrier has no reader yet.
 */
export function parseGhnScan(body: unknown): ParsedWebhook {
  return scans(field(body, 'OrderCode'), field(body, 'Status'), field(body, 'Time'));
}

export function parseGhtkScan(body: unknown): ParsedWebhook {
  const time = field(body, 'action_time');
  // Unzoned GHTK action times are Vietnam local time.
  const at =
    typeof time === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time)
      ? time.replace(' ', 'T') + '+07:00'
      : time;
  return scans(field(body, 'label_id'), rawStatus(field(body, 'status_id')), at);
}

const READERS: Partial<Record<CarrierCodeEnum, (body: unknown) => ParsedWebhook>> = {
  GHN: parseGhnScan,
};

function readForm(text: string): Record<string, string> {
  const data: Record<string, string> = Object.create(null);
  for (const pair of text.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 1) throw new Error('Expected form pair');
    const decode = (value: string) => decodeURIComponent(value.replaceAll('+', ' '));
    const key = decode(pair.slice(0, eq));
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) || Object.hasOwn(data, key))
      throw new Error('Invalid or duplicate form field');
    const value = pair.slice(eq + 1);
    // GHTK's published form example leaves the '+' in the ISO 8601 offset unescaped.
    // Preserve only that trailing offset; ordinary '+' characters still decode as spaces.
    data[key] = decode(
      key === 'action_time' ? value.replace(/\+(?=\d\d(?::|%3a)\d\d$)/i, '%2B') : value
    );
  }
  return data;
}

/** Native intake requires the declared media type; processing selects from disjoint wire shapes. */
export function readGhtkBody(
  raw: Uint8Array,
  media?: 'json' | 'form'
): Record<string, unknown> | null {
  try {
    const text = UTF8.decode(raw);
    const form = media === 'form' || (media === undefined && !text.trimStart().startsWith('{'));
    const body: unknown = form ? readForm(text) : JSON.parse(text);
    return body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Read the stored wire bytes again, preserving GHTK form support without relaxing other carriers.
 * The stored row is the only input; malformed rows become INVALID_PAYLOAD.
 */
export function parseWebhook(carrier: CarrierCodeEnum, raw: Uint8Array): ParsedWebhook {
  const reader = READERS[carrier];
  if (carrier === 'GHTK') return parseGhtkScan(readGhtkBody(raw));
  if (!reader) return { kind: 'NO_ADAPTER' };
  let body: unknown;
  try {
    body = JSON.parse(UTF8.decode(raw));
  } catch {
    return { kind: 'INVALID_PAYLOAD' };
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { kind: 'INVALID_PAYLOAD' };
  }
  return reader(body);
}
