import {
  type ImportRowIssue,
  isValidWarehouseCode,
  isValidWarehousePhone,
} from '@shipde/contracts';
import { validateCreateWarehouseDto } from '../warehouses/warehouses.dto';
import type { TemplateDefinition } from './imports.constants';
import { columnIndexToLetters } from './imports.parser';
export interface ValidatedRowResult {
  rowNumber: number;
  rawData: Record<string, string>;
  normalizedData: Record<string, any>;
  scopeIdentifier: string | null;
  status: 'VALID' | 'ERROR' | 'WARNING';
  issues: ImportRowIssue[];
}

/**
 * Validates a single mapped row against the template definition.
 */
export function validateImportRow(
  template: TemplateDefinition,
  rowNumber: number,
  rawData: Record<string, string>,
  mappedData: Record<string, string>,
  seenScopeCodes: Set<string>
): ValidatedRowResult {
  const issues: ImportRowIssue[] = [];
  const normalized: Record<string, any> = {};

  // 1. Validate Scope Identifier (code)
  const rawCode = mappedData[template.scopeField];
  let scopeIdentifier: string | null = null;

  if (!rawCode || rawCode.trim().length === 0) {
    issues.push({
      field: template.scopeField,
      code: 'MISSING_SCOPE_IDENTIFIER',
      message: `Dòng ${rowNumber}: Thiếu mã định danh phạm vi (${template.scopeField}). Định danh phạm vi là bắt buộc và không bao giờ được suy đoán.`,
      severity: 'BLOCKING',
    });
  } else {
    const cleanCode = rawCode.trim();
    // Only a valid code becomes the scope identifier (VARCHAR(64)); raw_data keeps the input.
    scopeIdentifier = isValidWarehouseCode(cleanCode) ? cleanCode : null;
    if (!isValidWarehouseCode(cleanCode)) {
      issues.push({
        field: template.scopeField,
        code: 'INVALID_SCOPE_IDENTIFIER',
        message: `Dòng ${rowNumber}: Mã (${cleanCode}) không hợp lệ (phải từ 2-64 ký tự: chữ cái, số, '-' hoặc '_').`,
        severity: 'BLOCKING',
      });
    } else if (seenScopeCodes.has(cleanCode.toUpperCase())) {
      issues.push({
        field: template.scopeField,
        code: 'DUPLICATE_SCOPE_IDENTIFIER',
        message: `Dòng ${rowNumber}: Trùng lặp mã định danh (${cleanCode}) trong cùng tệp tải lên.`,
        severity: 'BLOCKING',
      });
    } else {
      seenScopeCodes.add(cleanCode.toUpperCase());
    }
    normalized[template.scopeField] = cleanCode;
  }

  // 1.5. Structural check: surplus cells beyond the header width are preserved by the
  // parsers as `__extra_<col>` markers. They must surface as a blocking structural error
  // instead of letting the row (or part of it) disappear from the import.
  const extraColumns = Object.keys(mappedData).filter((key) => key.startsWith('__extra_'));
  if (extraColumns.length > 0) {
    const columnLabels = extraColumns
      .filter((key) => key !== '__extra_overflow')
      .map((key) => key.slice('__extra_'.length))
      .filter((idx) => /^\d+$/.test(idx))
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
      .map((idx) => columnIndexToLetters(parseInt(idx, 10)));
    const overflow = extraColumns.includes('__extra_overflow');
    issues.push({
      field: 'row_structure',
      code: 'EXTRA_COLUMNS',
      message: `Dòng ${rowNumber}: Fila chứa dữ liệu ở các cột vượt quá cấu trúc header${
        columnLabels.length > 0 ? ` (${columnLabels.join(', ')})` : ''
      }${overflow ? ' cùng với nhiều cột phụ khác' : ''}. Đây là lỗi cấu trúc tệp: dòng này bị loại khỏi nhập liệu.`,
      severity: 'BLOCKING',
    });
  }

  // 2. Validate Template Specific Fields
  for (const col of template.columns) {
    if (col.key === template.scopeField) continue; // Already validated above

    const rawVal = mappedData[col.key];
    const val = rawVal !== undefined ? rawVal.trim() : '';

    if (col.required) {
      if (!val || val.length === 0) {
        issues.push({
          field: col.key,
          code: 'REQUIRED_FIELD_MISSING',
          message: `Dòng ${rowNumber}: Trường bắt buộc '${col.header}' (${col.key}) không được để trống.`,
          severity: 'BLOCKING',
        });
      } else {
        validateFieldFormat(col.key, val, rowNumber, issues, normalized);
      }
    } else {
      // Optional field
      if (!val || val.length === 0) {
        if (col.warnIfEmpty) {
          // Nonblocking issue
          issues.push({
            field: col.key,
            code: 'DATA_INCOMPLETE',
            message: `Dòng ${rowNumber}: Dữ liệu tùy chọn '${col.header}' (${col.key}) để trống.`,
            severity: 'WARNING',
          });
        }
        normalized[col.key] = null;
      } else {
        validateFieldFormat(col.key, val, rowNumber, issues, normalized);
      }
    }
  }

  if (template.type === 'warehouses') {
    const warehouseFields = validateCreateWarehouseDto({
      code: mappedData.code,
      name: mappedData.name,
      contact_name: mappedData.contact_name,
      contact_phone: mappedData.contact_phone,
      address_line: mappedData.address_line,
      ward: mappedData.ward,
      district: mappedData.district,
      city: mappedData.city,
    });
    const flagged = new Set(issues.map(({ field }) => field));
    for (const issue of warehouseFields) {
      if (!flagged.has(issue.field)) issues.push({ ...issue, severity: 'BLOCKING' });
    }
    for (const field of ['ward', 'district', 'city']) {
      if (mappedData[field]?.length > 128) {
        issues.push({
          field,
          code: 'INVALID_LENGTH',
          message: 'Địa chỉ lấy hàng chỉ cho phép tối đa 128 ký tự cho trường này.',
          severity: 'BLOCKING',
        });
      }
    }
    if (normalized.status === 'INACTIVE' && normalized.is_default === true) {
      issues.push({
        field: 'is_default',
        code: 'INVALID_DEFAULT',
        message: 'Kho mặc định phải đang hoạt động.',
        severity: 'BLOCKING',
      });
    }
  }

  const hasBlocking = issues.some((i) => i.severity === 'BLOCKING');
  const hasWarning = issues.some((i) => i.severity === 'WARNING');
  const status: 'VALID' | 'ERROR' | 'WARNING' = hasBlocking
    ? 'ERROR'
    : hasWarning
      ? 'WARNING'
      : 'VALID';

  return {
    rowNumber,
    rawData,
    normalizedData: normalized,
    scopeIdentifier,
    status,
    issues,
  };
}

function validateFieldFormat(
  field: string,
  val: string,
  rowNumber: number,
  issues: ImportRowIssue[],
  normalized: Record<string, any>
): void {
  switch (field) {
    case 'name':
      if (val.length < 2 || val.length > 255) {
        issues.push({
          field,
          code: 'INVALID_LENGTH',
          message: `Dòng ${rowNumber}: Tên phải từ 2 đến 255 ký tự.`,
          severity: 'BLOCKING',
        });
      }
      normalized[field] = val;
      break;

    case 'status':
      const s = val.toLowerCase();
      if (s !== 'active' && s !== 'inactive') {
        issues.push({
          field,
          code: 'INVALID_STATUS',
          message: `Dòng ${rowNumber}: Trạng thái '${val}' không hợp lệ (chỉ chấp nhận active hoặc inactive).`,
          severity: 'BLOCKING',
        });
      } else {
        normalized[field] = s.toUpperCase();
      }
      break;

    case 'is_default':
      const def = val.toLowerCase();
      if (['true', '1', 'có', 'yes'].includes(def)) {
        normalized[field] = true;
      } else if (['false', '0', 'không', 'no'].includes(def)) {
        normalized[field] = false;
      } else {
        issues.push({
          field,
          code: 'INVALID_BOOLEAN',
          message: `Dòng ${rowNumber}: Mặc định '${val}' không hợp lệ (phải là true hoặc false).`,
          severity: 'BLOCKING',
        });
      }
      break;

    case 'contact_phone':
      if (!isValidWarehousePhone(val)) {
        issues.push({
          field,
          code: 'INVALID_PHONE_FORMAT',
          message: `Dòng ${rowNumber}: Số điện thoại không đúng định dạng Việt Nam.`,
          severity: 'BLOCKING',
        });
      }
      normalized[field] = val;
      break;

    case 'address_line':
      if (val.length < 3 || val.length > 500) {
        issues.push({
          field,
          code: 'INVALID_ADDRESS_LENGTH',
          message: `Dòng ${rowNumber}: Địa chỉ phải từ 3 đến 500 ký tự.`,
          severity: 'BLOCKING',
        });
      }
      normalized[field] = val;
      break;

    default:
      normalized[field] = val;
      break;
  }
}
