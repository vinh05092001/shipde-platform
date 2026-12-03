import { HttpStatus } from '@nestjs/common';
import { BulkEntityType, BulkActionType } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { validateScopeParams, type ScopeParams } from './bulk-scope.executor';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ValidatedBulkActionDto {
  entity_type: BulkEntityType;
  action: BulkActionType;
  ids: string[];
  params?: ScopeParams & {
    reason?: string;
  };
  confirm?: boolean;
  idempotency_key?: string;
}

/** Keys are opaque, control-free strings bounded by bulk_action_batches VARCHAR(255). */
export function validateBulkIdempotencyKey(
  value: unknown,
  field = 'idempotency_key'
): string | undefined {
  if (value === undefined) return undefined;
  const key = typeof value === 'string' ? value.trim() : '';
  const code =
    typeof value !== 'string'
      ? 'INVALID_TYPE'
      : [...key].length > 255
        ? 'MAX_LENGTH_EXCEEDED'
        : /[\u0000-\u001f\u007f-\u009f]/u.test(value)
          ? 'INVALID_CHARACTERS'
          : undefined;
  if (code) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Khóa idempotency không hợp lệ',
      false,
      'Sử dụng chuỗi tối đa 255 ký tự, không chứa ký tự điều khiển',
      [{ field, code, message: 'Khóa phải là chuỗi tối đa 255 ký tự, không chứa ký tự điều khiển' }]
    );
  }
  return key || undefined;
}

/**
 * Validates bulk action input payload against canonical schema and business invariants.
 * Throws CanonicalApiException with 400 status on validation failure.
 */
export function validateBulkActionDto(input: unknown, maxItems: number): ValidatedBulkActionDto {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Dữ liệu yêu cầu thực thi hàng loạt không hợp lệ',
      false,
      'Vui lòng cung cấp đối tượng JSON hợp lệ',
      [{ field: 'body', code: 'INVALID_OBJECT', message: 'Body must be a valid JSON object' }]
    );
  }

  const raw = input as Record<string, unknown>;
  const errors: { field: string; code: string; message: string }[] = [];

  // 1. entity_type validation
  const entityTypes: readonly string[] = Object.values(BulkEntityType);
  const entity = typeof raw.entity_type === 'string' ? raw.entity_type.trim().toLowerCase() : '';
  if (!raw.entity_type || typeof raw.entity_type !== 'string') {
    errors.push({
      field: 'entity_type',
      code: 'REQUIRED',
      message: 'entity_type là trường bắt buộc',
    });
  } else {
    if (!entityTypes.includes(entity)) {
      // BR-COM03-11: every unsupported entity string gets the same actionable code.
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'UNSUPPORTED_BULK_ENTITY',
        `Loại thực thể '${entity}' không được hỗ trợ`,
        false,
        'Chỉ hỗ trợ thực thi hàng loạt cho users, branches và warehouses'
      );
    }
  }

  // 2. action validation
  if (!raw.action || typeof raw.action !== 'string') {
    errors.push({
      field: 'action',
      code: 'REQUIRED',
      message: 'action là trường bắt buộc',
    });
  } else {
    const act = raw.action.trim().toLowerCase();
    // Scope assignment exists for users only; branches and warehouses take the other actions.
    const validActions = Object.values(BulkActionType).filter(
      (action) => action !== BulkActionType.ASSIGN_SCOPES || entity === BulkEntityType.USERS
    );
    if (!validActions.some((action) => action === act)) {
      errors.push({
        field: 'action',
        code: 'INVALID_ACTION',
        message: `action phải là một trong: ${validActions.join(', ')}`,
      });
    }
  }

  // 3. ids array validation
  if (!raw.ids || !Array.isArray(raw.ids)) {
    errors.push({
      field: 'ids',
      code: 'INVALID_ARRAY',
      message: 'ids phải là một mảng các mã định danh UUID',
    });
  } else if (raw.ids.length === 0) {
    errors.push({
      field: 'ids',
      code: 'EMPTY_ID_LIST',
      message: 'Danh sách IDs không được để trống',
    });
  } else if (raw.ids.length > maxItems) {
    errors.push({
      field: 'ids',
      code: 'MAX_ITEMS_EXCEEDED',
      message: `Danh sách ID vượt quá giới hạn tối đa cho phép (${maxItems})`,
    });
  } else {
    for (let i = 0; i < raw.ids.length; i++) {
      const id = raw.ids[i];
      if (typeof id !== 'string' || !UUID_REGEX.test(id.trim())) {
        errors.push({
          field: `ids[${i}]`,
          code: 'INVALID_UUID',
          message: `ID tại vị trí ${i} không đúng định dạng UUID`,
        });
        break; // report first invalid uuid to keep payload concise
      }
    }
  }

  // 4. Confirmation requirement for destructive actions
  const normalizedAction = typeof raw.action === 'string' ? raw.action.trim().toLowerCase() : '';
  if (normalizedAction === BulkActionType.DEACTIVATE && raw.confirm !== true) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'CONFIRMATION_REQUIRED',
      'Hành động này mang tính tạm ngưng/vô hiệu hóa diện rộng và yêu cầu xác nhận trước khi thực hiện (confirm: true)',
      false,
      'Vui lòng gửi kèm trường confirm: true để xác nhận thực thi'
    );
  }

  // Reason: required to deactivate users (BR-USR-07); audited only as [REDACTED].
  let validatedParams: ValidatedBulkActionDto['params'] = undefined;
  if (raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)) {
    const paramsObj = raw.params as Record<string, unknown>;
    validatedParams = {};

    if (paramsObj.reason !== undefined) {
      if (typeof paramsObj.reason !== 'string') {
        errors.push({
          field: 'params.reason',
          code: 'INVALID_TYPE',
          message: 'Lý do (reason) phải là chuỗi ký tự',
        });
      } else if (paramsObj.reason.length > 500) {
        errors.push({
          field: 'params.reason',
          code: 'MAX_LENGTH_EXCEEDED',
          message: 'Lý do không được vượt quá 500 ký tự',
        });
      } else {
        validatedParams.reason = paramsObj.reason.trim();
      }
    }
  }

  if (normalizedAction === BulkActionType.ASSIGN_SCOPES && entity === BulkEntityType.USERS) {
    validatedParams = { ...validatedParams, ...validateScopeParams(raw.params, errors) };
  }

  const deactivatesUsers =
    normalizedAction === BulkActionType.DEACTIVATE && entity === BulkEntityType.USERS;
  if (deactivatesUsers && !validatedParams?.reason) {
    errors.push({
      field: 'params.reason',
      code: 'REQUIRED',
      message: 'Lý do tạm dừng người dùng là bắt buộc',
    });
  }

  // 6. Idempotency key validation
  const validatedIdempotencyKey = validateBulkIdempotencyKey(raw.idempotency_key);

  if (errors.length > 0) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Dữ liệu yêu cầu thực thi hàng loạt không vượt qua kiểm tra tính hợp lệ',
      false,
      errors.map((e) => e.message).join('; '),
      errors
    );
  }

  return {
    entity_type: (raw.entity_type as string).trim().toLowerCase() as BulkEntityType,
    action: normalizedAction as BulkActionType,
    // Retain submitted spelling for verification of legacy persisted hashes.
    // The service canonicalizes UUIDs before new hashing and execution deduplication.
    ids: (raw.ids as string[]).map((id) => id.trim()),
    params: validatedParams,
    confirm: raw.confirm === true,
    idempotency_key: validatedIdempotencyKey,
  };
}
