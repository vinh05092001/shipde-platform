import type { components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from './carrier-account-input';
import type { CarrierProbe } from './carrier-probe';

export interface TestRow {
  id: string;
  account_id: string;
  status: string;
  /** Account state recorded with the outcome; replays return it verbatim. */
  account_status: string | null;
  checked_at: Date | null;
  latency_ms: number | null;
  error_code: string | null;
  capabilities: string[];
}

export interface Prepared {
  probe: CarrierProbe;
  request: string;
  account: {
    id: string;
    status: string;
    environment: string | null;
    external_account_ref: string | null;
    carrier_code: string;
  };
  version: { id: string; ciphertext: string };
}

export interface Replayed {
  row: TestRow;
  account_status: string;
}

/** Same key for another account or for a connect (D6); shared namespace with CAR-02. */
export function idempotencyConflict() {
  return new CanonicalApiException(
    409,
    'IDEMPOTENCY_CONFLICT',
    'Idempotency-Key đã được dùng cho nội dung kết nối khác',
    false,
    'Tạo Idempotency-Key mới cho yêu cầu đã thay đổi'
  );
}

/** Field names only; the submitted values never enter the error. */
export function testInput(id: unknown, key: unknown) {
  const fields = [];
  if (typeof id !== 'string' || !uuid.test(id)) fields.push('id');
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key))
    fields.push('Idempotency-Key');
  if (fields.length) {
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Yêu cầu kiểm tra kết nối không hợp lệ',
      false,
      undefined,
      fields.map((field) => ({ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }))
    );
  }
  return { id: (id as string).toLowerCase(), key: key as string };
}

type TestView = components['schemas']['CarrierConnectionTestResponse']['data'];
type Result = NonNullable<TestView['result']>;

/** CommandResponse plus the recorded outcome; never the credential, vault reference or body. */
export function view(row: TestRow, account_status: string): TestView {
  const done = row.status === 'SUCCEEDED' || row.status === 'FAILED';
  return {
    command_id: row.id,
    resource_id: row.account_id,
    status: done ? (row.status as 'SUCCEEDED' | 'FAILED') : 'PENDING',
    result: done
      ? {
          account_status,
          checked_at: row.checked_at?.toISOString() ?? null,
          latency_ms: row.latency_ms,
          error_code: row.error_code as Result['error_code'],
          capabilities: row.capabilities as Result['capabilities'],
        }
      : null,
  };
}
