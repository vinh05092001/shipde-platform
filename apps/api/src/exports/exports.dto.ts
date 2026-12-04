import { ExportFormat, ExportResource } from '@shipde/contracts';
import { RoleEnum } from '@prisma/client';
import { CanonicalFieldError } from '../auth/auth.service';
import { AUDIT_EXPORT_FILTERS, auditExportFilterErrors } from './audit-log-export.rows';

/** The validated POST /exports body; filters keys are already checked against the resource. */
export interface CreateExportJobDto {
  resource: ExportResource;
  format: ExportFormat;
  filters?: Record<string, unknown>;
  sync?: true;
}

const BODY_FIELDS = new Set(['resource', 'format', 'filters', 'sync']);

const FILTERS: Record<string, Set<string>> = {
  [ExportResource.USERS]: new Set(['status', 'role', 'clamp']),
  [ExportResource.WAREHOUSES]: new Set(['status', 'clamp']),
  [ExportResource.AUDIT_LOGS]: new Set(AUDIT_EXPORT_FILTERS),
};
const USER_ROLES = new Set<string>(Object.values(RoleEnum));

/**
 * Validates the DTO for creating an export job fail-closed with canonical field errors.
 */
export function validateCreateExportJobDto(body: unknown): {
  valid: boolean;
  dto?: CreateExportJobDto;
  errors: CanonicalFieldError[];
} {
  const errors: CanonicalFieldError[] = [];

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      valid: false,
      errors: [
        {
          field: 'body',
          code: 'INVALID_BODY',
          message: 'Nội dung yêu cầu phải là một đối tượng JSON hợp lệ',
        },
      ],
    };
  }

  const raw = body as Record<string, unknown>;

  // 0. unknown top-level fields: a misplaced filter must not silently broaden the export.
  for (const key of Object.keys(raw)) {
    if (!BODY_FIELDS.has(key)) {
      errors.push({
        field: key,
        code: 'UNSUPPORTED_FIELD',
        message: `Trường '${key}' không được hỗ trợ trong yêu cầu xuất dữ liệu`,
      });
    }
  }

  // 1. resource
  if (raw.resource === undefined || raw.resource === null || raw.resource === '') {
    errors.push({
      field: 'resource',
      code: 'REQUIRED',
      message: 'Loại tài nguyên xuất dữ liệu là bắt buộc',
    });
  } else if (typeof raw.resource !== 'string') {
    errors.push({
      field: 'resource',
      code: 'INVALID_TYPE',
      message: 'Loại tài nguyên phải là chuỗi ký tự',
    });
  } else if (!Object.hasOwn(FILTERS, raw.resource)) {
    errors.push({
      field: 'resource',
      code: 'UNSUPPORTED_RESOURCE',
      message: `Tài nguyên '${raw.resource}' không được hỗ trợ để xuất dữ liệu (chỉ hỗ trợ: users, warehouses, audit_logs)`,
    });
  }

  // 2. format
  if (raw.format === undefined || raw.format === null || raw.format === '') {
    errors.push({
      field: 'format',
      code: 'REQUIRED',
      message: 'Định dạng xuất dữ liệu là bắt buộc',
    });
  } else if (typeof raw.format !== 'string') {
    errors.push({
      field: 'format',
      code: 'INVALID_TYPE',
      message: 'Định dạng xuất phải là chuỗi ký tự',
    });
  } else if (raw.format !== ExportFormat.CSV) {
    errors.push({
      field: 'format',
      code: 'UNSUPPORTED_FORMAT',
      message: `Định dạng '${raw.format}' không được hỗ trợ (chỉ hỗ trợ: csv)`,
    });
  }

  // 3. filters
  let parsedFilters: Record<string, unknown> | undefined = undefined;
  // Optional, but an explicit null is not an object (OpenAPI declares no null).
  if (raw.filters !== undefined) {
    if (typeof raw.filters !== 'object' || raw.filters === null || Array.isArray(raw.filters)) {
      errors.push({
        field: 'filters',
        code: 'INVALID_TYPE',
        message: 'Bộ lọc filters phải là một đối tượng key-value hợp lệ',
      });
    } else {
      const filtersObj = raw.filters as Record<string, unknown>;
      const resourceStr = typeof raw.resource === 'string' ? raw.resource : '';
      const allowedKeys = Object.hasOwn(FILTERS, resourceStr) ? FILTERS[resourceStr] : undefined;

      for (const [key, val] of Object.entries(filtersObj)) {
        if (allowedKeys && !allowedKeys.has(key)) {
          errors.push({
            field: `filters.${key}`,
            code: 'UNSUPPORTED_FILTER',
            message: `Bộ lọc '${key}' không được hỗ trợ cho tài nguyên '${resourceStr}'`,
          });
          continue;
        }

        if (key === 'clamp') {
          if (typeof val !== 'boolean') {
            errors.push({
              field: 'filters.clamp',
              code: 'INVALID_TYPE',
              message: 'Bộ lọc clamp phải là kiểu boolean',
            });
          }
        } else if (key === 'role' && typeof val === 'string' && !USER_ROLES.has(val)) {
          errors.push({
            field: 'filters.role',
            code: 'INVALID_VALUE',
            message: 'Vai trò người dùng không hợp lệ',
          });
        } else {
          if (val !== undefined && val !== null && typeof val !== 'string') {
            errors.push({
              field: `filters.${key}`,
              code: 'INVALID_TYPE',
              message: `Bộ lọc ${key} phải là chuỗi ký tự`,
            });
          }
        }
      }

      if (resourceStr === ExportResource.AUDIT_LOGS)
        errors.push(...auditExportFilterErrors(filtersObj));
      parsedFilters = filtersObj;
    }
  }

  // 4. sync
  if (raw.sync !== undefined) {
    if (typeof raw.sync !== 'boolean') {
      errors.push({
        field: 'sync',
        code: 'INVALID_TYPE',
        message: 'Trường sync phải có kiểu boolean',
      });
    } else if (!raw.sync) {
      errors.push({
        field: 'sync',
        code: 'UNSUPPORTED_MODE',
        message: 'Chỉ hỗ trợ xuất dữ liệu đồng bộ',
      });
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    dto: {
      resource: raw.resource as ExportResource,
      format: raw.format as ExportFormat,
      filters: parsedFilters,
      sync: true,
    },
    errors: [],
  };
}
