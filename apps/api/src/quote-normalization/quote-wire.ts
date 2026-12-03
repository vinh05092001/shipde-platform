/**
 * Strict readers for carrier adapter output (FEAT-QTE-02 D3). Adapter output is untrusted: only own
 * data properties of plain objects and dense arrays are read, never getters or inherited keys, and
 * a failure names the field path only, never the value or an unexpected key.
 */
export class QuoteShapeError extends Error {
  constructor(readonly field: string) {
    super('INVALID_RESPONSE');
  }
}

function ownDataValue(target: object, key: string | symbol, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !('value' in descriptor)) throw new QuoteShapeError(field);
  return descriptor.value;
}

/** A plain object whose own keys all belong to `allowed`; absent keys read as undefined. */
export function readRecord(
  value: unknown,
  field: string,
  allowed: readonly string[]
): Map<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new QuoteShapeError(field);
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new QuoteShapeError(field);
  const fields = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) throw new QuoteShapeError(field);
    const child = field === '$' ? key : `${field}.${key}`;
    fields.set(key, ownDataValue(value, key, child));
  }
  return fields;
}

/** A dense, ordinary array of at most `max` items. */
export function readList(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new QuoteShapeError(field);
  }
  const length = value.length;
  if (length < 1 || length > max || Reflect.ownKeys(value).length !== length + 1) {
    throw new QuoteShapeError(field);
  }
  const items: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    items.push(ownDataValue(value, String(index), field));
  }
  return items;
}

/** Integer VND in 0..Number.MAX_SAFE_INTEGER. */
export function readVnd(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new QuoteShapeError(field);
  }
  return value;
}

export function readCount(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new QuoteShapeError(field);
  }
  return value;
}

export function readCode(value: unknown, field: string, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new QuoteShapeError(field);
  return value;
}

const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Strict RFC 3339 date-time to epoch milliseconds. The calendar date must exist (no 02-30), the
 * second must be below 60 and the offset within ±23:59. Fractions beyond milliseconds truncate.
 */
export function readDateTime(value: unknown, field: string): number {
  if (typeof value !== 'string') throw new QuoteShapeError(field);
  const match = DATE_TIME.exec(value);
  if (!match) throw new QuoteShapeError(field);
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const offsetHours = match[10] === undefined ? 0 : Number(match[10]);
  const offsetMinutes = match[11] === undefined ? 0 : Number(match[11]);
  if (hour > 23 || minute > 59 || second > 59 || offsetHours > 23 || offsetMinutes > 59) {
    throw new QuoteShapeError(field);
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new QuoteShapeError(field);
  }
  const millis = Number((match[7] ?? '').padEnd(3, '0').slice(0, 3));
  const sign = match[9] === '-' ? -1 : 1;
  const offsetMs = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  const epoch = date.getTime() + ((hour * 60 + minute) * 60 + second) * 1000 + millis - offsetMs;
  if (!Number.isSafeInteger(epoch) || Number.isNaN(new Date(epoch).getTime())) {
    throw new QuoteShapeError(field);
  }
  return epoch;
}
