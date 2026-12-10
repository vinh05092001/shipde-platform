import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';

export interface AllocationInput {
  bank_line_id: string;
  carrier_account_id: string;
  batch_ref: string;
  /** Whole VND, 1…Number.MAX_SAFE_INTEGER (D3). */
  amount_vnd: number;
}

const KEYS = new Set(['bank_line_id', 'carrier_account_id', 'batch_ref', 'amount_vnd']);
/** The carrier statement's batch reference format (FEAT-IMP-04), compared exactly. */
export const BATCH_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;

type Field = { field: string; code: string; message: string };

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu phân bổ khoản nhận không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** A single printable header value. Reject commas (including coalesced duplicate headers). */
export function allocationIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[\x21-\x2b\x2d-\x7e]{16,128}$/.test(raw)) {
    invalid([
      {
        field: 'Idempotency-Key',
        code: raw === undefined ? 'REQUIRED' : 'INVALID_FORMAT',
        message: 'Cần mã yêu cầu hợp lệ để xác nhận phân bổ',
      },
    ]);
  }
  return raw;
}

function id(record: Record<string, unknown>, field: string, fields: Field[]): string {
  const value = record[field];
  if (typeof value === 'string' && UUID.test(value)) return value.toLowerCase();
  const code = value === undefined ? 'REQUIRED' : 'INVALID_FORMAT';
  fields.push({ field, code, message: 'Cần một mã định danh UUID' });
  return '';
}

/**
 * Strict body for `POST /api/v1/bank-allocations` (D3). Field errors name the field and a code,
 * never the submitted value. The shop comes only from the session.
 */
export function allocationInput(body: unknown): AllocationInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid([{ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' }]);
  }
  const record = body as Record<string, unknown>;
  const fields: Field[] = [];
  if (Object.keys(record).some((k) => !KEYS.has(k))) {
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  }
  const bank_line_id = id(record, 'bank_line_id', fields);
  const carrier_account_id = id(record, 'carrier_account_id', fields);
  const ref = record.batch_ref;
  if (typeof ref !== 'string' || !BATCH_REF.test(ref)) {
    fields.push({
      field: 'batch_ref',
      code: ref === undefined ? 'REQUIRED' : 'INVALID_FORMAT',
      message: 'Mã bảng kê của hãng, tối đa 64 ký tự',
    });
  }
  const amount = record.amount_vnd;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) {
    fields.push({
      field: 'amount_vnd',
      code: amount === undefined ? 'REQUIRED' : 'INVALID_AMOUNT',
      message: 'Số tiền là số nguyên VND dương',
    });
  }
  if (fields.length) invalid(fields);
  return {
    bank_line_id,
    carrier_account_id,
    batch_ref: ref as string,
    amount_vnd: amount as number,
  };
}
