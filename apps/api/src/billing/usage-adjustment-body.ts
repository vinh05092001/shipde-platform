import { CanonicalApiException } from '../auth/auth.service';
import {
  BankBodyError,
  type BankBodyRequest,
  readBankStatementBody,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';

/** The admin adjustment route as Express matches it: case-insensitive, optional trailing slash. */
const ADJUST_PATH = /^\/api\/v1\/admin\/shops\/[^/]+\/billing\/adjustments\/?$/i;
const RENEWAL_PATH =
  /^\/api\/v1\/(?:billing\/payment-intents|admin\/billing\/transactions\/[^/]+\/(?:match|refund-outside-system)|webhooks\/sepay)\/?$/i;
/** Three short fields and a note of at most 500 code points (UTF-8, up to 4 bytes each) fit (D15). */
export const ADJUSTMENT_BODY_LIMIT = 4096;

/**
 * FEAT-BIL-02 D15, registered in `applyBodyParsers` before the global JSON parser: a caller that
 * AdminAuthGuard refuses gets 401/403 before the body is read, so this reader only sets the request aside, unread,
 * with the FEAT-IMP-05 helper; the controller reads it with `readAdjustmentBody` once authorized.
 */
export function registerAdjustmentBodyReader(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function billingAdjustmentReader(req: BankBodyRequest, _res: unknown, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !(ADJUST_PATH.test(pathname) || RENEWAL_PATH.test(pathname)))
      return next();
    setBankBodyAside(req, ADJUST_PATH.test(pathname) ? ADJUSTMENT_BODY_LIMIT : 16 * 1024);
    next();
  });
}

/**
 * Strict JSON (media type, UTF-8, no duplicated key) at most 1 KiB, read after authorization. A body
 * that cannot be used is the canonical 400 or 413; the submitted text is never echoed.
 */
export async function readAdjustmentBody(req: BankBodyRequest): Promise<unknown> {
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
