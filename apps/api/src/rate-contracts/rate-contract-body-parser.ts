import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { uploadBodyLimit } from '../attachments/attachments.dto';

/** The register route as Express matches it: case-insensitive, optional trailing slash. */
const REGISTER_PATH = /^\/api\/v1\/rate-contract-documents\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
/** The encodings the previous global JSON parser inflated (D8). */
const DECODERS: Record<string, (() => Transform) | undefined> = {
  identity: undefined,
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

type BodyRequest = IncomingMessage & { body?: unknown; path?: string; _body?: boolean };
type Problem = 'TOO_LONG' | 'INVALID_JSON' | 'NOT_JSON' | 'UNSUPPORTED_ENCODING';

function reject(req: BodyRequest, res: ServerResponse, problem: Problem) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  const status = problem === 'TOO_LONG' ? 413 : 400;
  // The submitted text is never echoed: the parser's own message can quote it (D7).
  const body = JSON.stringify({
    error: {
      code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: problem }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
}

/** Exactly `application/json`, with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * Route-scoped body reader for contract registration (FEAT-RATE-01 D8). Every body on this route is
 * read here, whatever its media type or encoding, so no global parser can answer it without the
 * canonical envelope and correlation id. gzip, deflate and br are inflated with the size cap applied
 * to the decoded bytes; any other encoding, media type or malformed JSON is 400, oversized is 413.
 * Register it before the global parsers: `_body` makes them skip the request.
 */
export function registerRateContractBodyParser(
  app: { use: (...args: any[]) => unknown },
  maxAttachmentBytes: number
): void {
  const limit = uploadBodyLimit(maxAttachmentBytes);
  // Compressed bytes are counted, not buffered: stored (level 0) deflate adds well under 1 %.
  const compressedLimit = 2 * limit;
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function rateContractJsonParser(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !REGISTER_PATH.test(pathname)) return next();
    req._body = true;
    const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
    const decoder = Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding] : null;
    const rawLimit = decoder ? compressedLimit : limit;
    if (Number(req.headers['content-length']) > rawLimit) {
      req.resume();
      return reject(req, res, 'TOO_LONG');
    }
    // Refused bodies are still read and counted, so chunked framing reaches the same 413 (D8).
    const refused: Problem | null =
      decoder === null
        ? 'UNSUPPORTED_ENCODING'
        : isJsonMediaType(req.headers['content-type'])
          ? null
          : 'NOT_JSON';
    const inflater: Transform | null = refused || !decoder ? null : decoder();
    const source: Readable | null = refused ? null : inflater ? req.pipe(inflater) : req;
    const chunks: Buffer[] = [];
    let size = 0;
    let rawSize = 0;
    let done = false;
    let requestEnded = false;
    let parsed: { value: unknown } | null = null;
    const fail = (problem: Problem) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      if (source && source !== req) {
        req.unpipe();
        source.destroy();
      }
      req.resume();
      reject(req, res, problem);
    };
    // Hand off only once the request itself has ended: a decoder can finish before trailing bytes
    // arrive, and those bytes must still count against the cap and never reach the global parsers.
    const finish = () => {
      if (done || !requestEnded) return;
      if (refused) return fail(refused);
      if (parsed === null) return;
      done = true;
      req.body = parsed.value;
      next();
    };
    req.on('data', (chunk: Buffer) => {
      rawSize += chunk.length;
      if (rawSize > rawLimit) fail('TOO_LONG');
    });
    req.on('end', () => {
      requestEnded = true;
      finish();
    });
    req.on('error', () => fail('INVALID_JSON'));
    if (source === null) return;
    source.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) return fail('TOO_LONG');
      chunks.push(chunk);
    });
    source.on('end', () => {
      if (done) return;
      try {
        parsed = { value: JSON.parse(UTF8.decode(Buffer.concat(chunks))) };
      } catch {
        return fail('INVALID_JSON');
      }
      chunks.length = 0;
      if (inflater) {
        // Keep reading (and counting) whatever follows the compressed stream.
        req.unpipe(inflater);
        req.resume();
      }
      finish();
    });
    // A corrupt compressed body is the client's input, not a server failure.
    if (source !== req) source.on('error', () => fail('INVALID_JSON'));
  });
}
