import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

import { registerRouteJsonReader } from '../addresses/address-body-parser';

const SUPPORT_CONNECT_PATH = /^\/api\/v1\/admin\/shops\/[^/]+\/carrier-accounts\/?$/i;

/** The two credential commands as Express matches them: case-insensitive, optional trailing slash. */
const CREDENTIAL_PATH =
  /^\/api\/v1\/(?:admin\/shops\/[^/]+\/)?carrier-accounts\/[^/]+\/credential\/(?:rotate|revoke)\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** A 4096-character token and its wrapper fit with room to spare. */
export const CREDENTIAL_BODY_LIMIT = 8 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/** Exactly `application/json` with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * Strict reading. An empty body is left undefined so the controller reports the missing fields;
 * a non-empty body must be declared UTF-8 JSON and parse.
 */
export function parseCredentialBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length) return undefined;
  if (!isJsonMediaType(contentType)) throw new Error('not JSON');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
}

function reject(req: BodyRequest, res: ServerResponse, status: 400 | 413) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  // The submitted text is never echoed: the parser's own message can quote the token.
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: status === 413 ? 'TOO_LONG' : 'INVALID_JSON' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/**
 * Route-scoped JSON reader for the credential commands (FEAT-CAR-05), modelled on the address
 * preview reader. Register it before the global JSON parser: it consumes the request, so the
 * global parser skips it, and a malformed, oversized or non-UTF-8 body gets the canonical
 * envelope instead of Nest's default handler, which can quote the submitted credential.
 */
export function registerCredentialBodyParser(app: { use: (...args: any[]) => unknown }): void {
  registerRouteJsonReader(app, SUPPORT_CONNECT_PATH, 16 * 1024);
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function carrierCredentialJsonParser(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !CREDENTIAL_PATH.test(pathname)) return next();
    if (Number(req.headers['content-length']) > CREDENTIAL_BODY_LIMIT) {
      req.resume();
      return reject(req, res, 413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= CREDENTIAL_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      reject(req, res, 413);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        req.body = parseCredentialBody(req.headers['content-type'], Buffer.concat(chunks));
      } catch {
        return reject(req, res, 400);
      }
      next();
    });
    req.on('error', () => {
      if (!done) {
        done = true;
        reject(req, res, 400);
      }
    });
  });
}
