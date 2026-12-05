/** Limits of SupportRequestCreate (openapi.yaml): code points, minimum after trimming. */
export const SUBJECT_LIMITS = { min: 5, max: 200 } as const;
export const DESCRIPTION_LIMITS = { min: 10, max: 5000 } as const;

export type SupportField = 'subject' | 'description';
export type FieldProblems = Partial<Record<SupportField, string>>;

export const FIELD_ORDER: readonly SupportField[] = ['subject', 'description'];

const length = (value: string) => Array.from(value).length;

/** Vietnamese messages from the UI states table; the counts use the same rule as the API. */
export function fieldProblems(subject: string, description: string): FieldProblems {
  const problems: FieldProblems = {};
  const s = length(subject.trim());
  if (s < SUBJECT_LIMITS.min || s > SUBJECT_LIMITS.max) {
    problems.subject = 'Tiêu đề phải từ 5 đến 200 ký tự.';
  }
  const d = length(description.trim());
  if (d < DESCRIPTION_LIMITS.min || d > DESCRIPTION_LIMITS.max) {
    problems.description = 'Mô tả phải từ 10 đến 5000 ký tự.';
  }
  return problems;
}

/**
 * One create request. Text, Idempotency-Key and request id are fixed when the user submits. A retry
 * after a lost answer sends exactly this command, so the API replays the first ticket instead of
 * creating a second one or answering IDEMPOTENCY_CONFLICT (AC-SUP-03).
 */
export interface SupportCreateCommand {
  readonly subject: string;
  readonly description: string;
  readonly idempotencyKey: string;
  /** Shown as the lookup code when the API never answered with its own correlation id. */
  readonly requestId: string;
  /**
   * FEAT-COM-08 D8: the form's draft, fixed at submit like the text. The API discards it in the
   * transaction that creates the ticket (a replay discards nothing). Null: no draft is named.
   * `createId` (round 9) names this create on the tombstone it writes; fixed with the command, so
   * a retry sends the same body and replays.
   */
  readonly draft: {
    readonly version: number | null;
    readonly writer: string;
    readonly createId: string;
  } | null;
}

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
export function randomHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A UUID v4 from getRandomValues. */
export function randomUuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Null while any field breaks its limit. The trimmed text is what the API stores. */
export function createSupportCommand(
  subject: string,
  description: string,
  draft: { version: number | null; writer: string } | null = null
): SupportCreateCommand | null {
  if (Object.keys(fieldProblems(subject, description)).length > 0) return null;
  return Object.freeze({
    subject: subject.trim(),
    description: description.trim(),
    idempotencyKey: randomHex(),
    requestId: `web-${randomHex()}`,
    draft:
      draft &&
      Object.freeze({ version: draft.version, writer: draft.writer, createId: randomUuid() }),
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Any canonical 8-4-4-4-12 hex id; seeded ids carry no RFC 4122 version. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
