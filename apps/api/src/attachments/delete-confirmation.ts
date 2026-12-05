import type { NestExpressApplication } from '@nestjs/platform-express';
import { CanonicalApiException } from '../auth/auth.service';
import {
  BankBodyError,
  type BankBodyRequest,
  parseBankStatementBody,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

export function registerAttachmentDeleteParser(app: Pick<NestExpressApplication, 'use'>): void {
  app.use((req: BankBodyRequest, _res: unknown, next: () => void) => {
    const path = req.path ?? '';
    if (req.method !== 'DELETE' || !/^(?:\/api\/v1)?\/attachments\/[^/]+\/?$/i.test(path))
      return next();
    // Express decodes :id before the guards. Route an undecodable segment through our UUID check.
    try {
      decodeURIComponent(path);
    } catch {
      req.url = '/api/v1/attachments/invalid';
    }
    setBankBodyAside(req, 4096);
    next();
  });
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
