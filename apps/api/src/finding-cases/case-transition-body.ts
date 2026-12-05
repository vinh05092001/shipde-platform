import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { isJsonMediaType, jsonProblem } from '../shipment-drafts/shipment-draft-body-parser';

/** `{"from":"CARRIER_ACCEPTED_PARTIAL","to":"ACCEPTED_UNPAID"}` is ~60 bytes; 1 KiB is ample. */
export const TRANSITION_BODY_LIMIT = 1024;
/** The transition target as Express matches it; groups: prefix, finding id, rest of the target. */
const TRANSITION_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/findings\/)([^/?#]+)(\/case\/transitions\/?(?:[?#].*)?)$/is;
/** The routed pathname (no query). */
const TRANSITION_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/transitions\/?$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };
type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'duplicate_key' | 'non_integer_number';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  duplicate_key: 'Một trường xuất hiện nhiều lần',
  non_integer_number: 'Mọi số phải là số nguyên',
};

/**
 * FEAT-CAS-03 D7: an undecodable finding id (`%FF`) would become Express's own 400 quoting the
 * value. It becomes a fixed non-UUID, so the session guards run first and the service answers 404.
 */
export function rewriteTransitionPath(url: string): string {
  const m = TRANSITION_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/** A decimal Content-Length other than zero, any non-decimal length, or any transfer coding. */
function declaresBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

function reject(req: BodyRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const status = problem === 'too_large' ? 413 : problem === 'not_json' ? 415 : 400;
  const code =
    status === 413
      ? 'PAYLOAD_TOO_LARGE'
      : status === 415
        ? 'UNSUPPORTED_MEDIA_TYPE'
        : 'VALIDATION_ERROR';
  const message = MESSAGES[problem];
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  // The submitted text is never echoed.
  res.end(
    JSON.stringify({
      error: {
        code,
        message,
        retryable: false,
        fields: [{ field: 'body', code: problem.toUpperCase(), message }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * Route-scoped reader for `POST /findings/{id}/case/transitions`, registered in `applyBodyParsers`
 * before the global JSON parser (D7). It consumes the body itself, so that parser (which skips a
 * finished stream) never sees it, and answers an oversized (413), non-JSON or compressed (415),
 * malformed, duplicate-key or rounded-number body (400) in the canonical envelope. A request with
 * no body continues; the controller then answers the missing body after authorization.
 */
export function registerCaseTransitionBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function caseTransitionBodyParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewriteTransitionPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!TRANSITION_PATH.test(pathname) || !declaresBody(req.headers)) return next();
    const length = req.headers['content-length'];
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > TRANSITION_BODY_LIMIT))
      return reject(req, res, /^\d+$/.test(length) ? 'too_large' : 'invalid_json');
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
      return reject(req, res, 'not_json');
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (problem: Problem) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      reject(req, res, problem);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > TRANSITION_BODY_LIMIT) return fail('too_large');
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      let text: string;
      try {
        text = UTF8.decode(Buffer.concat(chunks));
        req.body = JSON.parse(text);
      } catch {
        return fail('invalid_json');
      }
      const problem = jsonProblem(text);
      if (problem) return fail(problem);
      done = true;
      next();
    });
    req.on('error', () => fail('invalid_json'));
  });
}
