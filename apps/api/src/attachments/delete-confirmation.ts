import type { NestExpressApplication } from '@nestjs/platform-express';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';
import {
  BankBodyError,
  type BankBodyRequest,
  parseBankStatementBody,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

export const MAX_BULK_DELETE_IDS = 100;

const SINGLE_DELETE_PATH = /^(?:\/api\/v1)?\/attachments\/[^/]+\/?$/i;
const CLAIM_DELETE_PATH = /^(?:\/api\/v1)?\/claims\/[^/]+\/attachments\/[^/]+\/?$/i;
const BULK_DELETE_PATH = /^(?:\/api\/v1)?\/attachments\/bulk-delete\/?$/i;
const QUARANTINE_PATH = /^(?:\/api\/v1)?\/attachments\/[^/]+\/quarantine\/?$/i;
const SINGLE_DELETE_LIMIT = 4096;
const BULK_DELETE_LIMIT = 16 * 1024;

export function registerAttachmentDeleteParser(app: Pick<NestExpressApplication, 'use'>): void {
  app.use((req: BankBodyRequest, _res: unknown, next: () => void) => {
    const path = req.path ?? (req.url ?? '').split('?')[0];
    const claimDelete = CLAIM_DELETE_PATH.test(path);
    if (req.method === 'DELETE' && (claimDelete || SINGLE_DELETE_PATH.test(path))) {
      // Express decodes :id before the guards. Route an undecodable segment through our UUID check.
      try {
        decodeURIComponent(path);
      } catch {
        req.url = claimDelete
          ? '/api/v1/claims/invalid/attachments/invalid'
          : '/api/v1/attachments/invalid';
      }
      setBankBodyAside(req, SINGLE_DELETE_LIMIT);
      return next();
    }
    if (req.method === 'POST' && BULK_DELETE_PATH.test(path)) {
      setBankBodyAside(req, BULK_DELETE_LIMIT);
      return next();
    }
    if (req.method === 'POST' && QUARANTINE_PATH.test(path)) {
      setBankBodyAside(req, SINGLE_DELETE_LIMIT);
      return next();
    }
    next();
  });
}

export function requireQuarantineConfirmation(body: unknown): void {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !Object.hasOwn(body, 'confirm') ||
    (body as { confirm?: unknown }).confirm !== true
  ) {
    throw new CanonicalApiException(
      400,
      'CONFIRMATION_REQUIRED',
      'Vui lòng xác nhận cách ly tệp đính kèm.'
    );
  }
  if (Object.keys(body).length !== 1) {
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Yêu cầu cách ly chỉ chấp nhận trường confirm.'
    );
  }
}

export async function readDeleteConfirmation(req: BankBodyRequest): Promise<unknown> {
  try {
    return await readBankStatementBody(req, (type, raw) =>
      raw.length ? parseBankStatementBody(type, raw) : {}
    );
  } catch (error) {
    if (!(error instanceof BankBodyError)) throw error;
    const large = error.code === 'TOO_LONG';
    throw new CanonicalApiException(
      large ? 413 : 400,
      large ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      'Nội dung yêu cầu không hợp lệ.'
    );
  }
}

export function requireDeleteConfirmation(body: unknown): void {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !Object.hasOwn(body, 'confirm') ||
    (body as { confirm?: unknown }).confirm !== true
  )
    throw new CanonicalApiException(
      400,
      'CONFIRMATION_REQUIRED',
      'Vui lòng xác nhận xóa tệp đính kèm.'
    );
  if (Object.keys(body).length !== 1)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Yêu cầu xóa chỉ chấp nhận trường confirm.'
    );
}

export function requireBulkDeleteRequest(body: unknown): string[] {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !Object.hasOwn(body, 'confirm') ||
    (body as { confirm?: unknown }).confirm !== true
  )
    throw new CanonicalApiException(
      400,
      'CONFIRMATION_REQUIRED',
      'Vui lòng xác nhận xóa tệp đính kèm.'
    );
  if (Object.keys(body).some((key) => key !== 'confirm' && key !== 'ids'))
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Yêu cầu xóa hàng loạt chỉ chấp nhận trường confirm và ids.'
    );
  const rawIds = Object.hasOwn(body, 'ids') ? (body as { ids?: unknown }).ids : undefined;
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > MAX_BULK_DELETE_IDS)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      `Danh sách ids phải chứa từ 1 đến ${MAX_BULK_DELETE_IDS} mã tệp đính kèm.`
    );
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of rawIds) {
    if (typeof item !== 'string')
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Mỗi phần tử trong ids phải là chuỗi.'
      );
    const canonical = item === item.trim() && isUuid(item) ? item.toLowerCase() : item;
    if (seen.has(canonical))
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Danh sách ids không được chứa mã tệp đính kèm trùng lặp.'
      );
    seen.add(canonical);
    ids.push(item);
  }
  return ids;
}
