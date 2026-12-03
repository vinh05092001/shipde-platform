import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/** The action route as Express matches it: case-insensitive, optional trailing slash. */
const ACTION_PATH = /^\/api\/v1\/recipient-tracking\/[^/]+\/actions\/?$/i;
/** 200 characters fit even when every one is a JSON surrogate-pair escape (12 bytes). */
export const RECIPIENT_ACTION_BODY_LIMIT = 4 * 1024;

/** What the reader found wrong with the body; the controller answers it after the IP limit (D5). */
export type RecipientBodyProblem = 'invalid_json' | 'too_large';

export type RecipientBodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  _body?: boolean;
  recipientBodyProblem?: RecipientBodyProblem;
};

/**
 * The canonical 400/413 for a body the reader refused. The submitted text is never echoed: the
 * parser's own message can quote it.
 */
export function bodyProblemError(problem: RecipientBodyProblem): CanonicalApiException {
  const tooLarge = problem === 'too_large';
  return new CanonicalApiException(
    tooLarge ? 413 : 400,
    tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    'Nội dung yêu cầu không hợp lệ',
    false,
    undefined,
    [
      {
        field: 'body',
        code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON',
        message: tooLarge ? 'Nội dung quá lớn' : 'Body phải là JSON hợp lệ',
      },
    ]
  );
}

/**
 * Records the problem and passes the request on with no body, so the global JSON parser skips it and
 * the controller consumes the per-IP slot before it answers (D5: every request pays, malformed too).
 * The rest of the stream is drained and discarded.
 */
function refuse(req: RecipientBodyRequest, problem: RecipientBodyProblem, next: () => void) {
  req.recipientBodyProblem = problem;
  req.body = undefined;
  req._body = true;
  delete req.headers['content-length'];
  delete req.headers['transfer-encoding'];
  req.resume();
  next();
}

/**
 * Route-scoped strict JSON reader for `POST /api/v1/recipient-tracking/{token}/actions`
 * (FEAT-RECIP-02 D7), registered with the FEAT-RECIP-01 guards before the global JSON parser. An
 * empty, non-JSON, invalid UTF-8, duplicate-key or oversized body is recorded as a problem that the
 * controller answers with the canonical envelope once the request has consumed its IP slot.
 */
export function registerRecipientActionParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function strictActionJsonParser(
    req: RecipientBodyRequest,
    _res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !ACTION_PATH.test(pathname)) return next();
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (
      declared !== undefined &&
      /^[0-9]+$/.test(declared) &&
      Number(declared) > RECIPIENT_ACTION_BODY_LIMIT
    )
      return refuse(req, 'too_large', next);
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (problem: RecipientBodyProblem) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      refuse(req, problem, next);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= RECIPIENT_ACTION_BODY_LIMIT) return void chunks.push(chunk);
      fail('too_large');
    });
    req.on('end', () => {
      if (done) return;
      let body: unknown;
      try {
        body = parseStatementBody(req.headers['content-type'], Buffer.concat(chunks));
      } catch {
        return fail('invalid_json');
      }
      done = true;
      req.body = body;
      req._body = true;
      next();
    });
    req.on('error', () => fail('invalid_json'));
  });
}
