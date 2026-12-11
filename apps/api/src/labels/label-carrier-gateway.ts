/**
 * FEAT-LBL-01 A2 carrier port for the label read (CARRIER-ADAPTER `getLabel`). Inputs are plain
 * frozen data; the answer is normalised here before the read trusts it, so an adapter can never hand
 * the service a malformed or live object, or a label for another waybill (D10).
 */
export const CARRIER_LABEL_GATEWAY = Symbol('CARRIER_LABEL_GATEWAY');

export interface CarrierLabelRequest {
  readonly merchant_id: string;
  readonly carrier_account_id: string;
  readonly carrier_code: string;
  readonly environment: string;
  readonly tracking_code: string;
  readonly create_reference?: string;
}

export interface CarrierLabelGateway {
  /** True only when a label adapter is wired for the carrier. */
  supportsLabel(carrier_code: string): boolean;
  /** `signal` aborts at LABEL_DEADLINE_MS; an adapter must stop then. */
  getLabel(request: CarrierLabelRequest, signal: AbortSignal): Promise<unknown>;
}

/**
 * The binding until carrier label adapters ship (D10): no carrier is wired, so the label read never
 * calls a carrier and always serves the approved normalized rendering.
 */
export class UnconfirmedLabelGateway implements CarrierLabelGateway {
  supportsLabel(): boolean {
    return false;
  }
  getLabel(): Promise<unknown> {
    return Promise.resolve({ kind: 'NOT_SENT' });
  }
}

/** How long the read waits for the carrier before it serves the normalized label instead. */
export const LABEL_DEADLINE_MS = 8_000;
/** The largest carrier document accepted, in decoded bytes. */
export const MAX_LABEL_BYTES = 1024 * 1024;

export const LABEL_FORMATS = ['PDF', 'ZPL', 'PNG'] as const;
export type LabelFormat = (typeof LABEL_FORMATS)[number];

/** The first bytes each format must start with, so a document is what its format says. */
const SIGNATURES: Readonly<Record<LabelFormat, readonly number[]>> = Object.freeze({
  PDF: [0x25, 0x50, 0x44, 0x46, 0x2d],
  ZPL: [0x5e, 0x58, 0x41],
  PNG: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
});

/** Strict padded base64: whole quads, padding only at the end. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** The longest base64 text MAX_LABEL_BYTES can take. */
const MAX_BASE64_LENGTH = Math.ceil(MAX_LABEL_BYTES / 3) * 4;

export type CarrierDocument = {
  readonly format: LabelFormat;
  readonly content_base64: string;
  readonly byte_length: number;
};

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Reads an adapter's answer once into a new frozen document for `tracking_code`, or null when the
 * answer is anything but a well-formed label of that waybill (D10 point 4). Null means fallback.
 */
export function normalizeCarrierLabel(raw: unknown, tracking_code: string): CarrierDocument | null {
  const kind = field(raw, 'kind');
  const format = field(raw, 'format');
  const content = field(raw, 'content_base64');
  const waybill = field(raw, 'tracking_code');
  if (kind !== 'SUCCEEDED' || waybill !== tracking_code) return null;
  if (typeof format !== 'string' || !(LABEL_FORMATS as readonly string[]).includes(format))
    return null;
  if (typeof content !== 'string' || content.length === 0) return null;
  if (content.length > MAX_BASE64_LENGTH || !BASE64.test(content)) return null;
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_LABEL_BYTES) return null;
  const signature = SIGNATURES[format as LabelFormat];
  if (!signature.every((byte, i) => bytes[i] === byte)) return null;
  return Object.freeze({
    format: format as LabelFormat,
    content_base64: content,
    byte_length: bytes.length,
  });
}
