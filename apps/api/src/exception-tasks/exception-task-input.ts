import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

export type AssignmentInput = { assignee_user_id: string; version: number };
type FieldError = { field: string; code: string; message: string };

const KEYS = new Set(['assignee_user_id', 'version']);
/** exception_cases.version is a PostgreSQL integer. */
export const MAX_VERSION = 2_147_483_647;

function invalid(fields: FieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu không hợp lệ',
    false,
    undefined,
    fields
  );
}

/**
 * Validates an assignment command (D3): exactly `assignee_user_id` (a UUID) and `version` (the case
 * version the caller last saw, an integer 1..2^31-1). Errors name the field and never echo the value.
 */
export function assignmentInput(body: unknown): AssignmentInput {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    invalid([{ field: 'body', code: 'REQUIRED', message: 'Cần nội dung JSON dạng đối tượng' }]);
  const record = body as Record<string, unknown>;
  const fields: FieldError[] = [];
  if (Object.keys(record).some((key) => !KEYS.has(key)))
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  const assignee = record.assignee_user_id;
  if (!isUuid(assignee))
    fields.push({ field: 'assignee_user_id', code: 'INVALID', message: 'Phải là UUID người dùng' });
  const version = record.version;
  const versionOk =
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    version <= MAX_VERSION;
  if (!versionOk)
    fields.push({ field: 'version', code: 'INVALID', message: 'Phải là số nguyên từ 1' });
  if (fields.length) invalid(fields);
  return { assignee_user_id: (assignee as string).toLowerCase(), version: version as number };
}

/** A case id from the path: a UUID in any case, else null (answered 404, never 400). */
export function caseId(raw: unknown): string | null {
  return isUuid(raw) ? raw.toLowerCase() : null;
}
