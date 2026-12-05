import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { isImportTemplate } from './imports.constants';
export class UploadImportDto {
  template_type!: string;
  file_name?: string;
  content?: string;
  file_base64?: string;
  mime_type?: string;
}

export class ListImportsDto {
  template_type?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

export class ListImportRowsDto {
  status?: string;
  page?: number;
  limit?: number;
}

export function validateUploadImportDto(body: any): UploadImportDto {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Dữ liệu yêu cầu tải lên tệp nhập khẩu không hợp lệ',
      false,
      undefined,
      [
        {
          field: 'body',
          code: 'INVALID_BODY',
          message: 'Yêu cầu phải là một đối tượng JSON',
        },
      ]
    );
  }

  const errors: Array<{ field: string; code: string; message: string }> = [];

  if (body.template_type === undefined || body.template_type === null) {
    errors.push({
      field: 'template_type',
      code: 'REQUIRED',
      message: 'Loại mẫu nhập khẩu là bắt buộc',
    });
  } else if (typeof body.template_type !== 'string') {
    errors.push({
      field: 'template_type',
      code: 'INVALID_TYPE',
      message: 'Loại mẫu nhập khẩu phải là chuỗi ký tự',
    });
  } else if (!isImportTemplate(body.template_type)) {
    errors.push({
      field: 'template_type',
      code: 'INVALID_ENUM',
      message: 'Loại mẫu không hợp lệ. Cho phép: branches, warehouses',
    });
  }

  if (body.file_name !== undefined && typeof body.file_name !== 'string') {
    errors.push({
      field: 'file_name',
      code: 'INVALID_TYPE',
      message: 'Tên tệp phải là chuỗi ký tự',
    });
  }

  if (body.content !== undefined && typeof body.content !== 'string') {
    errors.push({
      field: 'content',
      code: 'INVALID_TYPE',
      message: 'Nội dung tệp phải là chuỗi ký tự',
    });
  }

  if (body.file_base64 !== undefined && typeof body.file_base64 !== 'string') {
    errors.push({
      field: 'file_base64',
      code: 'INVALID_TYPE',
      message: 'Dữ liệu base64 phải là chuỗi ký tự',
    });
  }

  if (body.mime_type !== undefined && typeof body.mime_type !== 'string') {
    errors.push({
      field: 'mime_type',
      code: 'INVALID_TYPE',
      message: 'MIME type phải là chuỗi ký tự',
    });
  }

  // Bounded metadata: matches imports.file_name VARCHAR(255) and mime_type VARCHAR(128).
  if (typeof body.file_name === 'string' && body.file_name.trim().length > 255) {
    errors.push({ field: 'file_name', code: 'TOO_LONG', message: 'Tối đa 255 ký tự' });
  }
  if (typeof body.mime_type === 'string' && body.mime_type.trim().length > 128) {
    errors.push({ field: 'mime_type', code: 'TOO_LONG', message: 'Tối đa 128 ký tự' });
  }

  if (errors.length > 0) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Dữ liệu tải lên tệp nhập khẩu không hợp lệ',
      false,
      undefined,
      errors
    );
  }

  return {
    template_type: body.template_type.trim(),
    file_name: body.file_name ? body.file_name.trim() : undefined,
    content: body.content,
    file_base64: body.file_base64,
    mime_type: body.mime_type ? body.mime_type.trim() : undefined,
  };
}
