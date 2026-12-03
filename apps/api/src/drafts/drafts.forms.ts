import { CanonicalApiException } from '../auth/auth.service';

/**
 * Recoverable forms (FEAT-COM-08 D2). A draft accepts only the listed text fields, each up to its
 * length, and requires the capability that submits the form. Later slices add forms here.
 */
export const DRAFT_FORMS: Record<string, { permission: string; fields: Record<string, number> }> = {
  support_request: {
    permission: 'support:request_create',
    fields: { subject: 200, description: 5000, context_type: 32, context_id: 64 },
  },
};

export type DraftForm = (typeof DRAFT_FORMS)[string] & { key: string };
export type DraftSave = {
  version: number | null;
  fields: Record<string, string>;
  /** The form instance saving (D8), so the ticket it creates discards its own saves. */
  writer: string | null;
};

/**
 * What a create knows about the form's draft (D8); null when the create names no draft. `createId`
 * is the client's id for this create, recorded on the tombstone it writes and returned with
 * DRAFT_DISCARDED, so only the form that sent this create treats the tombstone as its own ticket.
 */
export type DraftClaim = { version: number | null; writer: string | null; createId: string | null };

export const DRAFT_WRITER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isDraftVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

function invalid(field: string, message: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Bản nháp không hợp lệ',
    false,
    'Sửa nội dung rồi lưu lại',
    [{ field, code: 'INVALID', message }]
  );
}

export function draftForm(key: unknown): DraftForm {
  if (typeof key !== 'string' || !Object.hasOwn(DRAFT_FORMS, key)) {
    return invalid('form_key', 'Biểu mẫu không hỗ trợ bản nháp');
  }
  return { key, ...DRAFT_FORMS[key] };
}

/** Validates a save body against the form's closed field list. Unknown keys are rejected, not dropped. */
export function draftSave(form: DraftForm, raw: unknown): DraftSave {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return invalid('body', 'Thiếu nội dung');
  const body = raw as Record<string, unknown>;
  const extra = Object.keys(body).find((key) => !['version', 'fields', 'writer'].includes(key));
  if (extra !== undefined) return invalid(extra || 'body', 'Trường không được hỗ trợ');
  // D4: every save states the version it was based on; omitting it is not the same as null.
  if (!Object.hasOwn(body, 'version')) return invalid('version', 'Thiếu phiên bản');
  const version = body.version;
  if (version !== null && !isDraftVersion(version))
    return invalid('version', 'Phiên bản không hợp lệ');
  const writer = body.writer ?? null;
  if (writer !== null && (typeof writer !== 'string' || !DRAFT_WRITER.test(writer))) {
    return invalid('writer', 'Mã biểu mẫu không hợp lệ');
  }
  const fields = body.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return invalid('fields', 'Thiếu nội dung biểu mẫu');
  }
  for (const [name, value] of Object.entries(fields)) {
    const max = Object.hasOwn(form.fields, name) ? form.fields[name] : undefined;
    if (max === undefined) return invalid(`fields.${name}`, 'Trường không được hỗ trợ');
    if (typeof value !== 'string' || [...value].length > max) {
      return invalid(`fields.${name}`, `Tối đa ${max} ký tự`);
    }
  }
  return {
    version: version as number | null,
    fields: fields as Record<string, string>,
    writer: writer as string | null,
  };
}

/**
 * The version a DELETE discards (D8): `?version=N` for the draft the client last saw, absent when
 * it knows no live draft. A decimal 1..2^53-1 without leading zeros; a repeated key is refused.
 */
export function draftDiscardVersion(query: unknown): number | null {
  const raw =
    query && typeof query === 'object' ? (query as Record<string, unknown>).version : undefined;
  if (raw === undefined) return null;
  const version = typeof raw === 'string' && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(version) && version >= 1
    ? version
    : invalid('version', 'Phiên bản không hợp lệ');
}
