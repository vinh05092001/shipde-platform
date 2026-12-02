/**
 * Deterministic text folding for Vietnamese administrative names (FEAT-ADR-01, Slice A1).
 * Pure functions only: no I/O, no locale-dependent APIs, no external lookups.
 */

/** Administrative-unit prefixes after folding, longest first so "thanh pho" wins over "tp". */
const UNIT_PREFIXES = [
  'thanh pho',
  'thi tran',
  'thi xa',
  'phuong',
  'huyen',
  'quan',
  'tinh',
  'tp',
  'tx',
  'tt',
  'xa',
  'q',
  'h',
  'p',
  'x',
];

/**
 * Lower-cases, removes Vietnamese diacritics (including đ/Đ), turns punctuation into spaces,
 * collapses whitespace and strips leading zeros from numeric tokens ("Phường 05" → "phuong 5").
 */
export function foldText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((token) => (/^\d+$/.test(token) ? String(Number(token)) : token))
    .join(' ');
}

/** Removes one leading unit prefix from folded text: "tp hcm" → "hcm", "q1" → "1". */
export function stripUnitPrefix(folded: string): string {
  for (const prefix of UNIT_PREFIXES) {
    if (folded.startsWith(prefix + ' ') && folded.length > prefix.length + 1) {
      return folded.slice(prefix.length + 1);
    }
    // Abbreviation glued to a number, e.g. "q1", "p5", "q01".
    const glued = new RegExp(`^${prefix}(\\d+)$`).exec(folded);
    if (glued && prefix.length <= 2) return String(Number(glued[1]));
  }
  return folded;
}

/**
 * Every comparable key for a raw input. Both the prefixed and the stripped form are kept, so a
 * name that itself starts like a prefix (e.g. "Xa La") still matches.
 */
export function matchKeys(raw: string): Set<string> {
  const folded = foldText(raw);
  const stripped = stripUnitPrefix(folded);
  const keys = new Set([folded, stripped].filter(Boolean));
  for (const key of [...keys]) keys.add(key.replace(/ /g, ''));
  return keys;
}
