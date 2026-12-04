import { CanonicalApiException } from '../auth/auth.service';
import {
  BankBodyError,
  type BankBodyRequest,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

/** The supersede command as Express matches it: case-insensitive, optional trailing slash. */
const SUPERSEDE_PATH = /^\/api\/v1\/raw-imports\/[^/]+\/supersede\/?$/i;
/** One UUID field: anything larger is not a supersede command (D15). */
export const SUPERSEDE_BODY_LIMIT = 1024;

/**
 * FEAT-IMP-01 D15: route reader for `POST /api/v1/raw-imports/{id}/supersede`, registered in
 * `applyBodyParsers` before the global JSON parser. It only sets the body aside, unread, with the
 * FEAT-IMP-05 helper, so 401/403 come first; the controller reads it with `readSupersedeBody`.
 */
export function registerRawImportSupersedeReader(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function rawImportSupersedeJsonParser(
    req: BankBodyRequest,
    _res: unknown,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !SUPERSEDE_PATH.test(pathname)) return next();
    setBankBodyAside(req, SUPERSEDE_BODY_LIMIT);
    next();
  });
}

/** Strict JSON after authorization: canonical 400 or 413; the submitted text is never echoed. */
export async function readSupersedeBody(req: BankBodyRequest): Promise<unknown> {
  try {
    return await readBankStatementBody(req);
  } catch (error) {
    const tooLarge = error instanceof BankBodyError && error.code === 'TOO_LONG';
    const code = tooLarge ? 'TOO_LONG' : 'INVALID_JSON';
    const message = 'Nội dung yêu cầu không hợp lệ';
    throw new CanonicalApiException(
      tooLarge ? 413 : 400,
      tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message,
      false,
      undefined,
      [{ field: 'body', code, message }]
    );
  }
}
