// FEAT-IMP-02 D6: the fail-closed primitives every stored-value check is built from.

/** Stored data that does not have the shape the import wrote: fail closed (500), never guess. */
export class StoredValidationError extends Error {}

export function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new StoredValidationError();
  return value as number;
}

export function text(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new StoredValidationError();
  return value;
}

/** A count no larger than `max` (a writer bound). */
export function bounded(value: unknown, max: number): number {
  if (count(value) > max) throw new StoredValidationError();
  return value as number;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new StoredValidationError();
  return value as T;
}

export function nullableCount(value: unknown): number | null {
  return value === null ? null : count(value);
}

export function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new StoredValidationError();
  return value;
}

/** Fails closed unless `ok`: a stored value outside the domain the import writes (D6). */
export function check(ok: boolean): void {
  if (!ok) throw new StoredValidationError();
}
