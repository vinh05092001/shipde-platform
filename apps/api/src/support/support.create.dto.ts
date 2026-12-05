import { CanonicalApiException } from '../auth/auth.service';
import { DRAFT_WRITER, isDraftVersion, type DraftClaim } from '../drafts/drafts.forms';
import { isUuid, supportContexts } from './support.query';

const fields = new Set([
  'subject',
  'description',
  'context_type',
  'context_id',
  'draft_version',
  'draft_writer',
  'draft_create_id',
]);

function invalid(): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Nội dung yêu cầu hỗ trợ không hợp lệ');
}

function ticketText(value: unknown, min: number, max: number) {
  if (typeof value !== 'string' || [...value.trim()].length < min || [...value].length > max)
    return invalid();
  return value;
}

export function ticketInput(raw: unknown) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => !fields.has(key))
  )
    return invalid();
  const body = raw as Record<string, unknown>;
  const context_type = supportContexts.find(
    (type) => type === (body.context_type === undefined ? 'NONE' : body.context_type)
  );
  if (!context_type) return invalid();
  const context_id = body.context_id ?? null;
  if (
    context_type === 'NONE'
      ? context_id !== null
      : typeof context_id !== 'string' || !isUuid(context_id)
  )
    return invalid();
  return {
    subject: ticketText(body.subject, 5, 200),
    description: ticketText(body.description, 10, 5000),
    context_type,
    context_id: context_id as string | null,
  };
}

export function createKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !key.trim())
    return invalid();
  return key;
}

/**
 * The form draft this create discards (FEAT-COM-08 D8): `draft_version` is the version the form
 * last knew (null: none), `draft_writer` the form instance id it sends with each save,
 * `draft_create_id` the client's id for this create (fixed with the command, so a retry replays).
 * A body with none of these keys names no draft and none is touched. Call after ticketInput (the
 * body is an object).
 */
export function draftClaim(raw: unknown): DraftClaim | null {
  const body = raw as Record<string, unknown>;
  const keys = ['draft_version', 'draft_writer', 'draft_create_id'];
  if (!keys.some((key) => Object.hasOwn(body, key))) return null;
  const version = body.draft_version ?? null;
  const writer = body.draft_writer ?? null;
  const createId = body.draft_create_id ?? null;
  if (version !== null && !isDraftVersion(version)) return invalid();
  const uuid = (value: unknown) =>
    value === null || (typeof value === 'string' && DRAFT_WRITER.test(value));
  if (!uuid(writer) || !uuid(createId)) return invalid();
  return {
    version: version as number | null,
    writer: writer as string | null,
    createId: createId as string | null,
  };
}
