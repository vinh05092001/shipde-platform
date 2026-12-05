import { CarrierCode, type TrackingCanonicalStatus } from '@shipde/contracts';
import type { CanonicalFieldError } from '../auth/auth.service';
import { validInstant, validRawStatus } from './resolve-query';
import { CANONICAL_TRACKING_STATUSES } from './status-mapper';

/** A validated publication: one carrier version and its exact raw -> canonical entries (D10). */
export interface MappingVersionInput {
  carrierCode: CarrierCode;
  version: string;
  /** Null: the server's current instant at publication (D11). */
  effectiveFrom: Date | null;
  source: string;
  evidenceRef: string;
  entries: { rawStatus: string; canonicalStatus: TrackingCanonicalStatus }[];
}

/** Column bounds of `tracking_status_mapping_versions` (VARCHAR counts code points). */
const VERSION_MAX = 40;
const PROVENANCE_MAX = 200;
export const MAX_ENTRIES = 500;
const TOP = new Set([
  'carrier_code',
  'version',
  'effective_from',
  'source',
  'evidence_ref',
  'entries',
]);
const ENTRY = new Set(['raw_status', 'canonical_status']);
const CANONICAL = new Set<string>(CANONICAL_TRACKING_STATUSES);
const CARRIERS = new Set<string>(Object.values(CarrierCode));
// C0 and C1 control characters, DEL and (in `u` mode, unpaired only) surrogate halves.
const NOT_TEXT = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;

type Parsed =
  | { input: MappingVersionInput; fields?: undefined }
  | { input?: undefined; fields: CanonicalFieldError[] };

const err = (field: string, code: string, message: string): CanonicalFieldError => ({
  field,
  code,
  message,
});

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Non-blank (JavaScript trim rule), at most `max` code points, no controls (D10). */
function validText(value: string, max: number): boolean {
  const length = [...value].length;
  return length <= max && value.trim().length > 0 && !NOT_TEXT.test(value);
}

/**
 * Parses and validates the publish body text after authorization (D10, D11). Field errors name a
 * path and a reason only: submitted values and unknown member names are never echoed. `now` is the
 * server instant a given start may not precede.
 */
export function parsePublishInput(text: string | null | undefined, now: Date): Parsed {
  let body: unknown;
  try {
    body = typeof text === 'string' ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!isObject(body)) {
    return { fields: [err('body', 'INVALID_FORMAT', 'Nội dung phải là một đối tượng JSON')] };
  }
  const fields: CanonicalFieldError[] = [];
  if (Object.keys(body).some((key) => !TOP.has(key))) {
    fields.push(err('body', 'UNKNOWN_FIELD', 'Trường không được hỗ trợ'));
  }
  const text_ = (name: string, required: boolean, valid: (v: string) => boolean) => {
    const value = body[name];
    if (value === undefined) {
      if (required) fields.push(err(name, 'REQUIRED', 'Thiếu trường bắt buộc'));
      return null;
    }
    if (typeof value !== 'string') {
      fields.push(err(name, 'INVALID_TYPE', 'Trường phải là chuỗi'));
      return null;
    }
    if (!valid(value)) {
      fields.push(err(name, 'INVALID_FORMAT', 'Giá trị không đúng định dạng'));
      return null;
    }
    return value;
  };
  const carrier = text_('carrier_code', true, (v) => CARRIERS.has(v));
  const version = text_('version', true, (v) => validText(v, VERSION_MAX));
  const start = text_('effective_from', false, validInstant);
  const source = text_('source', true, (v) => validText(v, PROVENANCE_MAX));
  const evidence = text_('evidence_ref', true, (v) => validText(v, PROVENANCE_MAX));
  const effectiveFrom = start === null ? null : new Date(start);
  // A publication never changes how an instant already past reads (D11).
  if (effectiveFrom !== null && effectiveFrom.getTime() < now.getTime()) {
    fields.push(err('effective_from', 'IN_PAST', 'Thời điểm hiệu lực không được ở quá khứ'));
  }
  const entries = parseEntries(body.entries, fields);
  if (fields.length > 0 || !carrier || !version || !source || !evidence || !entries) {
    return { fields };
  }
  return {
    input: {
      carrierCode: carrier as CarrierCode,
      version,
      effectiveFrom,
      source,
      evidenceRef: evidence,
      entries,
    },
  };
}

/** 1–500 entries of exactly `raw_status` and `canonical_status`; one reading per raw key (D4). */
function parseEntries(
  value: unknown,
  fields: CanonicalFieldError[]
): MappingVersionInput['entries'] | null {
  if (value === undefined) {
    fields.push(err('entries', 'REQUIRED', 'Thiếu trường bắt buộc'));
    return null;
  }
  if (!Array.isArray(value)) {
    fields.push(err('entries', 'INVALID_TYPE', 'Trường phải là danh sách'));
    return null;
  }
  if (value.length === 0 || value.length > MAX_ENTRIES) {
    fields.push(err('entries', 'INVALID_LENGTH', 'Cần từ 1 đến 500 ánh xạ'));
    return null;
  }
  const out: MappingVersionInput['entries'] = [];
  const seen = new Set<string>();
  value.forEach((item, i) => {
    const at = `entries[${i}]`;
    if (!isObject(item)) {
      fields.push(err(at, 'INVALID_TYPE', 'Mỗi ánh xạ phải là một đối tượng'));
      return;
    }
    if (Object.keys(item).some((key) => !ENTRY.has(key))) {
      fields.push(err(at, 'UNKNOWN_FIELD', 'Trường không được hỗ trợ'));
    }
    const raw = item.raw_status;
    const canonical = item.canonical_status;
    let ok = true;
    if (typeof raw !== 'string' || !validRawStatus(raw)) {
      fields.push(err(`${at}.raw_status`, 'INVALID_FORMAT', 'Trạng thái gốc không hợp lệ'));
      ok = false;
    } else if (seen.has(raw)) {
      fields.push(err(`${at}.raw_status`, 'DUPLICATE', 'Trạng thái gốc bị lặp'));
      ok = false;
    }
    if (typeof canonical !== 'string' || !CANONICAL.has(canonical)) {
      fields.push(
        err(`${at}.canonical_status`, 'NOT_IN_TAXONOMY', 'Trạng thái chuẩn không hợp lệ')
      );
      ok = false;
    }
    if (typeof raw === 'string') seen.add(raw);
    if (ok) {
      out.push({
        rawStatus: raw as string,
        canonicalStatus: canonical as TrackingCanonicalStatus,
      });
    }
  });
  return out.length === value.length ? out : null;
}
