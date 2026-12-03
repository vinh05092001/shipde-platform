import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';

/** What the warehouse found on receipt (D2); the DB CHECK lists the same values. */
export const RETURN_ISSUE_TYPES = ['MISSING_ITEM', 'WRONG_ITEM', 'DAMAGED'] as const;
export type ReturnIssueType = (typeof RETURN_ISSUE_TYPES)[number];

const ISSUE_TYPES: ReadonlySet<string> = new Set(RETURN_ISSUE_TYPES);

export function returnNotFound(): CanonicalApiException {
  return new CanonicalApiException(404, 'RETURN_NOT_FOUND', 'Không tìm thấy hồ sơ hàng hoàn.');
}

/**
 * A body the route reader could not accept (D7): malformed, empty, non-JSON, duplicate-key (400)
 * or oversized (413). The reader only records it; it is raised at the body step of D5, after the
 * session, permission, return and scope checks.
 */
export class UnreadableIssueBody {
  constructor(readonly status: 400 | 413) {}
}

function unreadable(status: 400 | 413): CanonicalApiException {
  const tooLarge = status === 413;
  return new CanonicalApiException(
    status,
    tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    'Nội dung yêu cầu không hợp lệ',
    false,
    undefined,
    [
      tooLarge
        ? { field: 'body', code: 'TOO_LONG', message: 'Nội dung quá lớn.' }
        : { field: 'body', code: 'INVALID_JSON', message: 'Nội dung phải là JSON hợp lệ.' },
    ]
  );
}

function invalid(fields: CanonicalFieldError[]): CanonicalApiException {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu sự cố hàng hoàn không hợp lệ.',
    false,
    undefined,
    fields
  );
}

/**
 * The body is exactly `{ issue_type }`. Waybill, shipment, evidence, actor, time, amount and
 * scope come from the server, so any other key is refused rather than ignored (D2). The
 * submitted value is never quoted back.
 */
export function parseIssueType(body: unknown): ReturnIssueType {
  if (body instanceof UnreadableIssueBody) throw unreadable(body.status);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw invalid([
      { field: 'body', code: 'INVALID_TYPE', message: 'Body phải là đối tượng JSON.' },
    ]);
  const input = body as Record<string, unknown>;
  const fields: CanonicalFieldError[] = Object.keys(input)
    .filter((key) => key !== 'issue_type')
    .map((field) => ({ field, code: 'UNKNOWN_FIELD', message: 'Trường không được hỗ trợ.' }));
  const value = input.issue_type;
  if (!Object.hasOwn(input, 'issue_type'))
    fields.push({ field: 'issue_type', code: 'REQUIRED', message: 'Cần loại sự cố.' });
  else if (typeof value !== 'string' || !ISSUE_TYPES.has(value))
    fields.push({
      field: 'issue_type',
      code: 'INVALID_VALUE',
      message: 'Loại sự cố phải là MISSING_ITEM, WRONG_ITEM hoặc DAMAGED.',
    });
  if (fields.length) throw invalid(fields);
  return value as ReturnIssueType;
}
