import { CONTENT_KEYS, FEE_PAYERS, type DraftContent, type DraftPatch } from './draft-api';

export type FieldName = (typeof CONTENT_KEYS)[number];
/** What the operator typed, kept as text so nothing is rounded or lost while editing. */
export type DraftValues = Record<FieldName, string>;
export type Problems = Partial<Record<FieldName | 'dimensions', string>>;

export const LABEL: Record<FieldName, string> = {
  weight_gram: 'Khối lượng (gram)',
  length_cm: 'Dài (cm)',
  width_cm: 'Rộng (cm)',
  height_cm: 'Cao (cm)',
  declared_value_vnd: 'Giá trị khai báo (VND)',
  cod_vnd: 'Tiền thu hộ COD (VND)',
  fee_payer: 'Người trả phí',
  note: 'Ghi chú cho hãng',
};
export const PAYER_LABEL: Record<DraftContent['fee_payer'], string> = {
  SHOP: 'Shop trả',
  RECIPIENT: 'Người nhận trả',
  OTHER: 'Bên khác trả',
};
export const NOTE_MAX = 500;
/**
 * The note's length as the API counts it: Unicode code points after NFC (shipment-draft-input.ts),
 * never UTF-16 units, so an emoji counts once. The textarea has no maxLength: the browser would cut
 * by UTF-16 units, silently; a note over the limit is a field error instead.
 */
export const noteLength = (text: string) => Array.from(text.normalize('NFC')).length;
const DIMENSIONS = ['length_cm', 'width_cm', 'height_cm'] as const;

export function valuesOf(content: DraftContent): DraftValues {
  const text = (v: number | null) => (v === null ? '' : String(v));
  return {
    weight_gram: String(content.weight_gram),
    length_cm: text(content.length_cm),
    width_cm: text(content.width_cm),
    height_cm: text(content.height_cm),
    declared_value_vnd: String(content.declared_value_vnd),
    cod_vnd: String(content.cod_vnd),
    fee_payer: content.fee_payer,
    note: content.note ?? '',
  };
}

/** Whole decimal digits only (no sign, point or exponent), inside the contract's range. */
function integer(text: string, min: number, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,16}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/** Checks every field at once; `content` is what the typed values stand for when all are valid. */
export function parseValues(values: DraftValues): {
  problems: Problems;
  content: DraftContent | null;
} {
  const problems: Problems = {};
  const next: Partial<DraftContent> = {};
  const weight = integer(values.weight_gram, 1, 1_000_000);
  if (weight === null) problems.weight_gram = 'Nhập số gram nguyên từ 1 đến 1.000.000';
  else next.weight_gram = weight;
  const filled = DIMENSIONS.filter((k) => values[k].trim() !== '');
  if (filled.length === 0) {
    for (const k of DIMENSIONS) next[k] = null;
  } else if (filled.length < 3) {
    problems.dimensions = 'Nhập đủ dài, rộng và cao, hoặc để trống cả ba';
  } else {
    for (const k of DIMENSIONS) {
      const n = integer(values[k], 1, 1000);
      if (n === null) problems[k] = 'Nhập số cm nguyên từ 1 đến 1.000';
      else next[k] = n;
    }
  }
  for (const k of ['declared_value_vnd', 'cod_vnd'] as const) {
    const n = integer(values[k], 0, Number.MAX_SAFE_INTEGER);
    if (n === null) problems[k] = 'Nhập số tiền VND nguyên, không âm';
    else next[k] = n;
  }
  const payer = FEE_PAYERS.find((p) => p === values.fee_payer);
  if (!payer) problems.fee_payer = 'Chọn người trả phí';
  else next.fee_payer = payer;
  const note = values.note;
  // The limit is checked on the text as typed, before a blank note becomes null (D13(c)).
  if (noteLength(note) > NOTE_MAX) problems.note = `Ghi chú tối đa ${NOTE_MAX} ký tự`;
  else if (note.trim() === '') next.note = null;
  else next.note = note;
  if (Object.keys(problems).length > 0) return { problems, content: null };
  return { problems, content: next as DraftContent };
}

/**
 * Checks every field at once and, when all are valid, returns the PATCH that carries only what
 * differs from `base` (dimensions travel as a triple). `patch` is null when nothing changed.
 */
export function buildPatch(
  values: DraftValues,
  base: DraftContent & { version: number }
): { problems: Problems; patch: DraftPatch | null } {
  const { problems, content } = parseValues(values);
  if (!content) return { problems, patch: null };
  const patch: DraftPatch = { version: base.version };
  for (const k of changedFields(values, base)) Object.assign(patch, { [k]: content[k] });
  return { problems, patch: Object.keys(patch).length > 1 ? patch : null };
}

/**
 * True only for a PATCH `buildPatch` could have built from exactly these `values` (D13c, e): a
 * positive safe-integer version, at least one content field and nothing else, the dimensions as a
 * whole triple, and every field equal to what the values parse to by the builder's own rules.
 */
export function isPatchOf(patch: Record<string, unknown>, values: DraftValues): boolean {
  const { version, ...fields } = patch;
  if (!Number.isSafeInteger(version) || (version as number) < 1) return false;
  const keys = Object.keys(fields);
  if (keys.length === 0 || !keys.every((k) => CONTENT_KEYS.some((c) => c === k))) return false;
  const dims = DIMENSIONS.filter((k) => k in fields).length;
  if (dims !== 0 && dims !== DIMENSIONS.length) return false;
  const { content } = parseValues(values);
  return content !== null && keys.every((k) => fields[k] === content[k as FieldName]);
}

/**
 * What a field's text stands for, as a save would send it: whole numbers by value (so `0250000`
 * is 250000), a blank dimension or note as null, the note otherwise exactly as typed. Text that
 * is not a valid value stands for itself and so never equals a stored value.
 */
function meaning(k: FieldName, text: string): string | number | null {
  if (k === 'fee_payer') return text;
  if (k === 'note') return text.trim() === '' ? null : text;
  const trimmed = text.trim();
  if (trimmed === '' && (DIMENSIONS as readonly string[]).includes(k)) return null;
  const n = /^\d{1,16}$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  return Number.isSafeInteger(n) ? n : text;
}

/**
 * The fields the operator changed from `base`, by value, not by text. Dimensions count as one
 * triple: if any of the three differs, all three are changed. Used for the PATCH and for the 409
 * merge, so a field kept as "changed" after a reload is exactly one the save would send.
 */
export function changedFields(values: DraftValues, base: DraftContent): FieldName[] {
  const differs = (k: FieldName) => meaning(k, values[k]) !== base[k];
  const changed: FieldName[] = [];
  if (DIMENSIONS.some(differs)) changed.push(...DIMENSIONS);
  for (const k of ['weight_gram', 'declared_value_vnd', 'cod_vnd', 'fee_payer', 'note'] as const)
    if (differs(k)) changed.push(k);
  return changed;
}
