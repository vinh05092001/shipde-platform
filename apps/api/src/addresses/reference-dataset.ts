import { createHash } from 'node:crypto';
import { foldText } from './address-text';
import { REFERENCE_UNITS, type ReferenceUnit, type UnitLevel } from './reference-units';

/**
 * Pure validation of a two-tier administrative dataset release (FEAT-ADR-01 Slice A3, AI-TOOL-09).
 * The file is accepted whole or rejected whole: any problem throws before anything is written.
 */
export type DatasetErrorCode =
  | 'INVALID_PROVENANCE'
  | 'CHECKSUM_MISMATCH'
  | 'TOO_LARGE'
  | 'INVALID_JSON'
  | 'MALFORMED_ROW'
  | 'DUPLICATE_CODE'
  | 'UNKNOWN_PARENT';

export class ReferenceDatasetError extends Error {
  constructor(
    readonly code: DatasetErrorCode,
    /** Row position such as `wards[12]`; never the row content. */
    readonly at: string | null = null
  ) {
    super(at ? `${code} at ${at}` : code);
  }
}

export interface Provenance {
  source: string;
  datasetVersion: string;
  expectedSha256: string;
  importer: string;
}

export interface ParsedDataset {
  sha256: string;
  label: string;
  units: ReferenceUnit[];
  counts: Record<UnitLevel, number>;
}

export const MAX_DATASET_BYTES = 32 * 1024 * 1024;
export const MAX_DATASET_UNITS = 20_000;

/** Official unit types allowed per level; the database CHECK holds the same list. */
const TYPES: Record<'PROVINCE' | 'WARD', readonly string[]> = {
  PROVINCE: ['Thành phố', 'Tỉnh'],
  WARD: ['Phường', 'Xã', 'Đặc khu', 'Thị trấn'],
};
const CODE_PATTERN: Record<'PROVINCE' | 'WARD', RegExp> = { PROVINCE: /^\d{2}$/, WARD: /^\d{5}$/ };

const PROVENANCE_RULES: Record<keyof Omit<Provenance, 'expectedSha256'>, RegExp> = {
  source: /^[\w./:@-]{1,128}$/,
  datasetVersion: /^[\w.-]{1,32}$/,
  importer: /^[\w.@:-]{1,64}$/,
};

/** Informal province spellings carried over from the A1 seed when code and name still agree. */
const SEED_PROVINCES = new Map(
  REFERENCE_UNITS.filter((u) => u.level === 'PROVINCE').map((u) => [u.code, u])
);

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

export function assertProvenance(provenance: Provenance): void {
  const ok =
    typeof provenance.expectedSha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(provenance.expectedSha256) &&
    Object.entries(PROVENANCE_RULES).every(([key, rule]) => {
      const value: unknown = provenance[key as keyof Provenance];
      return typeof value === 'string' && rule.test(value);
    });
  if (!ok) throw new ReferenceDatasetError('INVALID_PROVENANCE');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readRow(row: unknown, level: 'PROVINCE' | 'WARD', at: string): ReferenceUnit {
  if (!isRecord(row)) throw new ReferenceDatasetError('MALFORMED_ROW', at);
  const { code, name, full_name: fullName, province_code: parent } = row;
  if (
    typeof code !== 'string' ||
    !CODE_PATTERN[level].test(code) ||
    typeof name !== 'string' ||
    typeof fullName !== 'string' ||
    // Only known columns are checked; a province's own province_code (often null) is ignored.
    (level === 'WARD' && typeof parent !== 'string')
  ) {
    throw new ReferenceDatasetError('MALFORMED_ROW', at);
  }
  const official = name.normalize('NFC').trim();
  const full = fullName.normalize('NFC').trim();
  const type = TYPES[level].find((t) => full === `${t} ${official}`);
  if (!official || [...official].length > 128 || !type) {
    throw new ReferenceDatasetError('MALFORMED_ROW', at);
  }
  const seed = level === 'PROVINCE' ? SEED_PROVINCES.get(code) : undefined;
  const aliases = seed && foldText(seed.name) === foldText(official) ? seed.aliases : undefined;
  return {
    code,
    level,
    type,
    name: official,
    parent: level === 'WARD' ? String(parent) : null,
    aliases,
  };
}

/**
 * Verifies the pinned SHA-256 over the exact file bytes, then parses `{provinces, wards}` rows in
 * the dataset's column names (`code`, `name`, `full_name`, `province_code`). Extra columns are
 * ignored. Codes are unique across levels and every ward's province exists in the same file.
 */
export function parseReferenceDataset(bytes: Uint8Array, provenance: Provenance): ParsedDataset {
  assertProvenance(provenance);
  if (bytes.byteLength > MAX_DATASET_BYTES) throw new ReferenceDatasetError('TOO_LARGE');
  const sha256 = sha256Hex(bytes);
  if (sha256 !== provenance.expectedSha256) throw new ReferenceDatasetError('CHECKSUM_MISMATCH');

  const document = decodeJson(bytes);
  if (
    !isRecord(document) ||
    !Array.isArray(document.provinces) ||
    !Array.isArray(document.wards) ||
    document.provinces.length === 0
  ) {
    throw new ReferenceDatasetError('MALFORMED_ROW', 'document');
  }
  if (document.provinces.length + document.wards.length > MAX_DATASET_UNITS) {
    throw new ReferenceDatasetError('TOO_LARGE');
  }

  const provinceCount = document.provinces.length;
  const units = [
    ...document.provinces.map((row, i) => readRow(row, 'PROVINCE', `provinces[${i}]`)),
    ...document.wards.map((row, i) => readRow(row, 'WARD', `wards[${i}]`)),
  ];
  const seen = new Set<string>();
  units.forEach((unit, i) => {
    if (seen.has(unit.code))
      throw new ReferenceDatasetError('DUPLICATE_CODE', unitAt(i, provinceCount));
    seen.add(unit.code);
  });
  const provinces = new Set(units.filter((u) => u.level === 'PROVINCE').map((u) => u.code));
  units.forEach((unit, i) => {
    if (unit.parent !== null && !provinces.has(unit.parent)) {
      throw new ReferenceDatasetError('UNKNOWN_PARENT', unitAt(i, provinceCount));
    }
  });

  const count = (level: UnitLevel) => units.filter((u) => u.level === level).length;
  return {
    sha256,
    label: `${provenance.datasetVersion}+${sha256.slice(0, 12)}`,
    units,
    counts: { PROVINCE: count('PROVINCE'), DISTRICT: count('DISTRICT'), WARD: count('WARD') },
  };
}

function decodeJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ReferenceDatasetError('INVALID_JSON');
  }
}

function unitAt(index: number, provinces: number): string {
  return index < provinces ? `provinces[${index}]` : `wards[${index - provinces}]`;
}
