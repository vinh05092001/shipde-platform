/**
 * Deterministic text folding for Vietnamese administrative names (FEAT-ADR-01, Slice A1).
 * Pure functions only: no I/O, no locale-dependent APIs, no external lookups.
 */

/** Folded unit-type prefixes and the official type they denote, longest first. */
const UNIT_PREFIXES: readonly (readonly [string, string])[] = [
  ['thanh pho', 'Thành phố'],
  ['thi tran', 'Thị trấn'],
  ['dac khu', 'Đặc khu'],
  ['thi xa', 'Thị xã'],
  ['phuong', 'Phường'],
  ['huyen', 'Huyện'],
  ['quan', 'Quận'],
  ['tinh', 'Tỉnh'],
  ['tp', 'Thành phố'],
  ['tx', 'Thị xã'],
  ['tt', 'Thị trấn'],
  ['xa', 'Xã'],
  ['q', 'Quận'],
  ['h', 'Huyện'],
  ['p', 'Phường'],
  ['x', 'Xã'],
];

/**
 * NFKC first (full-width letters and digits become ASCII), then removes Vietnamese diacritics
 * (including đ/Đ) and lower-cases. Only punctuation and whitespace become separators; every other
 * character is kept, so it cannot silently match. Numeric tokens lose zero padding ("05" → "5").
 */
export function foldText(value: string): string {
  return value
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[\p{P}\s]+/gu, ' ')
    .trim()
    .split(' ')
    .map((token) => token.replace(/^0+(?=\d)/, ''))
    .join(' ');
}

/** One reading of an input: an explicit official type (or none) and the comparable name keys. */
export interface UnitReading {
  type: string | null;
  keys: Set<string>;
}

const keysOf = (name: string) => new Set([name, name.replace(/ /g, '')]);

/**
 * Every reading of a raw unit name. The whole text is always an untyped reading, so a name that
 * starts like a prefix ("Xa La") still matches. A leading type word or abbreviation, separate
 * ("Quận 1", "Q. 1") or glued to a number ("Quận1", "Q01"), adds a typed reading that only units
 * of that official type may match.
 */
export function readUnit(raw: string): UnitReading[] {
  const folded = foldText(raw);
  if (!folded) return [];
  const readings: UnitReading[] = [{ type: null, keys: keysOf(folded) }];
  const compact = folded.replace(/ /g, '');
  for (const [prefix, type] of UNIT_PREFIXES) {
    const glued = compact.match(new RegExp(`^${prefix.replace(/ /g, '')}(\\d+)$`));
    const name = folded.startsWith(prefix + ' ')
      ? folded.slice(prefix.length + 1)
      : glued && glued[1].replace(/^0+(?=\d)/, '');
    if (name) {
      readings.push({ type, keys: keysOf(name) });
      break;
    }
  }
  return readings;
}
