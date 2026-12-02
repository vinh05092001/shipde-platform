import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError } from './shipment-draft-http';

export const SHIPMENT_DRAFT_PATH = '/api/v1/shipment-drafts';
/** A draft body is a handful of numbers and a 500-character note; 16 KiB is many times that. */
export const SHIPMENT_DRAFT_BODY_LIMIT = 16 * 1024;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type DraftRequest = IncomingMessage & { body?: unknown; _body?: boolean };
type Problem = 'too_large' | 'invalid_json' | 'not_json';

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
};

/** Exactly `application/json`, optionally with one `charset=utf-8` parameter. */
export function isJsonMediaType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const [type, ...params] = contentType.split(';').map((p) => p.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

function reject(req: DraftRequest, res: ServerResponse, problem: Problem) {
  req.resume();
  const message = MESSAGES[problem];
  // The submitted text is never echoed.
  sendError(req, res, problem === 'too_large' ? 413 : 400, {
    code: problem === 'too_large' ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    retryable: false,
    fields: [{ field: 'body', code: problem.toUpperCase(), message }],
  });
}

/**
 * Route-scoped body reader for /shipment-drafts (D8). Registered before the global JSON parser, it
 * marks every request on the path as read so that parser skips it, and answers a malformed, non-JSON,
 * compressed or oversized body in the canonical envelope instead of Nest's bare error. Requests
 * without a body continue untouched; the controller turns a missing body into a field error.
 */
export function registerShipmentDraftBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(
    SHIPMENT_DRAFT_PATH,
    function shipmentDraftBodyParser(req: DraftRequest, res: ServerResponse, next: () => void) {
      req._body = true;
      // Only create and update read a body; a body sent with a read is ignored, never parsed.
      if (req.method !== 'POST' && req.method !== 'PATCH') return next();
      const length = Number(req.headers['content-length'] ?? 0);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && !(length > 0)) return next();
      if (length > SHIPMENT_DRAFT_BODY_LIMIT) return reject(req, res, 'too_large');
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
        if (size > SHIPMENT_DRAFT_BODY_LIMIT) return fail('too_large');
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        try {
          req.body = JSON.parse(UTF8.decode(Buffer.concat(chunks)));
        } catch {
          return fail('invalid_json');
        }
        done = true;
        next();
      });
      req.on('error', () => fail('invalid_json'));
    }
  );
}
