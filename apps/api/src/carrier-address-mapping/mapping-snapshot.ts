import { createHash } from 'node:crypto';
import { CARRIER_BOUNDARY_ALIASES, CarrierCode } from '@shipde/contracts';
import type { AddressLevel } from './resolve-query';
import { validInstant } from './resolve-query';

/**
 * Pure validation of a pinned carrier address-mapping snapshot (FEAT-ADR-02 Slice A2, D9). The
 * file is accepted whole or rejected whole: every problem throws before anything is written.
 */
export type SnapshotErrorCode =
  | 'INVALID_PROVENANCE'
  | 'CHECKSUM_MISMATCH'
  | 'TOO_LARGE'
  | 'INVALID_JSON'
  | 'DUPLICATE_KEY'
  | 'MALFORMED_SNAPSHOT'
  | 'UNKNOWN_CARRIER'
  | 'INVALID_RANGE'
  | 'MALFORMED_ROW'
  | 'DUPLICATE_CODE'
  | 'VERSION_EXISTS'
  | 'NOT_FUTURE'
  | 'OVERLAPPING_RANGE';

export class MappingSnapshotError extends Error {
  constructor(
    readonly code: SnapshotErrorCode,
    /** Field name or row position such as `entries[12]`; never the submitted content. */
    readonly at: string | null = null
  ) {
    super(at ? `${code} at ${at}` : code);
  }
}

export interface SnapshotProvenance {
  /** Where the snapshot was taken from, e.g. `ghn-master-data@2026-12-01`. */
  source: string;
  /** SHA-256 of the reviewed file in hex (either case), recorded before the import. */
  expectedSha256: string;
}

export interface SnapshotEntry {
  level: AddressLevel;
  canonicalCode: string;
  carrierIdentifier: string;
}

export interface ParsedSnapshot {
  carrierCode: CarrierCode;
  version: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  source: string;
  /** Provenance stored on the version: the file checksum. */
  evidenceRef: string;
  entries: SnapshotEntry[];
}

export const SNAPSHOT_FORMAT = 'shipde.carrier-address-mapping.v1';
export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
export const MAX_SNAPSHOT_ENTRIES = 20_000;

const SOURCE = /^[\w./:@+-]{1,200}$/;
const VERSION = /^[A-Za-z0-9._-]{1,40}$/;
const CODE = /^[0-9]{1,10}$/;
// C0/C1 controls (NUL cannot be stored in PostgreSQL text at all) are never part of an identifier.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// A lone UTF-16 surrogate (from a JSON escape) is not a character PostgreSQL can store.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LEVELS = new Set<string>(['PROVINCE', 'DISTRICT', 'WARD']);
const CARRIERS = new Set<string>(Object.values(CarrierCode));
const TOP_KEYS = ['format', 'carrier_code', 'version', 'effective_from', 'effective_to', 'entries'];
const ENTRY_KEYS = ['level', 'canonical_code', 'carrier_identifier'];

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

/** Aliases (VTP, JT_EXPRESS) resolve through the shared alias table; the result must be a member. */
function carrierOf(raw: unknown): CarrierCode {
  if (typeof raw !== 'string' || !Object.hasOwn(CARRIER_BOUNDARY_ALIASES, raw)) {
    throw new MappingSnapshotError('UNKNOWN_CARRIER', 'carrier_code');
  }
  const code = CARRIER_BOUNDARY_ALIASES[raw];
  if (!CARRIERS.has(code)) throw new MappingSnapshotError('UNKNOWN_CARRIER', 'carrier_code');
  return code;
}

/** RFC 3339 instant with a zone and at most milliseconds, inside UTC years 0000-9999 (D4, D5). */
function instantOf(raw: unknown, field: string): Date {
  if (typeof raw !== 'string' || !validInstant(raw)) {
    throw new MappingSnapshotError('INVALID_RANGE', field);
  }
  const instant = new Date(raw);
  if (!/^\d{4}-/.test(instant.toISOString())) {
    throw new MappingSnapshotError('INVALID_RANGE', field);
  }
  return instant;
}

function identifierOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !LONE_SURROGATE.test(value) &&
    value.trim() !== '' &&
    !CONTROL.test(value) &&
    // VARCHAR(64) counts characters, so count code points, not UTF-16 units.
    [...value].length <= 64
  );
}

function entryOf(row: unknown, at: string): SnapshotEntry {
  if (!isRecord(row) || !hasExactKeys(row, ENTRY_KEYS)) {
    throw new MappingSnapshotError('MALFORMED_ROW', at);
  }
  const { level, canonical_code: code, carrier_identifier: identifier } = row;
  // Identifiers are opaque strings: a JSON number (GHN province IDs) must be quoted, so no value
  // is ever rounded or reformatted on its way to the carrier.
  if (
    typeof level !== 'string' ||
    !LEVELS.has(level) ||
    typeof code !== 'string' ||
    !CODE.test(code) ||
    !identifierOk(identifier)
  ) {
    throw new MappingSnapshotError('MALFORMED_ROW', at);
  }
  return { level: level as AddressLevel, canonicalCode: code, carrierIdentifier: identifier };
}

const JSON_SPACE = new Set([' ', '\t', '\n', '\r']);

/**
 * JSON.parse keeps only the last of a repeated key, so a hidden first value would never be
 * validated. Scans text JSON.parse has already accepted: a string followed by `:` is a key, and
 * keys are compared decoded, so `"a"` and `"\u0061"` are the same key.
 */
export function hasDuplicateKey(text: string): boolean {
  const objects: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '{') objects.push(new Set());
    else if (char === '[') objects.push(null);
    else if (char === '}' || char === ']') objects.pop();
    else if (char === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (JSON_SPACE.has(text[next])) next += 1;
      const keys = objects[objects.length - 1];
      if (keys && text[next] === ':') {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (keys.has(key)) return true;
        keys.add(key);
      }
      i = end;
    }
  }
  return false;
}

export function assertProvenance(provenance: SnapshotProvenance): void {
  if (
    typeof provenance.source !== 'string' ||
    !SOURCE.test(provenance.source) ||
    typeof provenance.expectedSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(provenance.expectedSha256)
  ) {
    throw new MappingSnapshotError('INVALID_PROVENANCE');
  }
}

/**
 * Checks the operator's checksum before reading the content, then validates the whole snapshot:
 * format tag, carrier, version label, range and every entry, with no duplicate (level, code).
 */
export function parseMappingSnapshot(
  bytes: Uint8Array,
  provenance: SnapshotProvenance
): ParsedSnapshot {
  assertProvenance(provenance);
  if (bytes.length > MAX_SNAPSHOT_BYTES) throw new MappingSnapshotError('TOO_LARGE');
  const sha256 = sha256Hex(bytes);
  if (sha256 !== provenance.expectedSha256.toLowerCase())
    throw new MappingSnapshotError('CHECKSUM_MISMATCH');
  let text: string;
  let doc: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    doc = JSON.parse(text);
  } catch {
    throw new MappingSnapshotError('INVALID_JSON');
  }
  if (hasDuplicateKey(text)) throw new MappingSnapshotError('DUPLICATE_KEY');
  if (!isRecord(doc) || !hasExactKeys(doc, TOP_KEYS) || doc.format !== SNAPSHOT_FORMAT) {
    throw new MappingSnapshotError('MALFORMED_SNAPSHOT');
  }
  const carrierCode = carrierOf(doc.carrier_code);
  if (typeof doc.version !== 'string' || !VERSION.test(doc.version)) {
    throw new MappingSnapshotError('MALFORMED_SNAPSHOT', 'version');
  }
  const effectiveFrom = instantOf(doc.effective_from, 'effective_from');
  const effectiveTo =
    doc.effective_to === null ? null : instantOf(doc.effective_to, 'effective_to');
  if (effectiveTo !== null && effectiveTo.getTime() <= effectiveFrom.getTime()) {
    throw new MappingSnapshotError('INVALID_RANGE', 'effective_to');
  }
  const rows = doc.entries;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_SNAPSHOT_ENTRIES) {
    throw new MappingSnapshotError('MALFORMED_SNAPSHOT', 'entries');
  }
  const seen = new Set<string>();
  const entries = rows.map((row: unknown, index) => {
    const at = `entries[${index}]`;
    const entry = entryOf(row, at);
    const key = `${entry.level}:${entry.canonicalCode}`;
    if (seen.has(key)) throw new MappingSnapshotError('DUPLICATE_CODE', at);
    seen.add(key);
    return entry;
  });
  return {
    carrierCode,
    version: doc.version,
    effectiveFrom,
    effectiveTo,
    source: provenance.source,
    evidenceRef: `sha256:${sha256}`,
    entries,
  };
}
