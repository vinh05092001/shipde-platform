import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The command routes as Express matches them: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, event id, `/requeue|discard` plus the rest of the target.
 */
const COMMAND_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/admin\/jobs\/outbox-events\/)([^/?#]+)(\/(?:requeue|discard)\/?(?:[?#].*)?)$/is;
const COMMAND_PATH = /^\/api\/v1\/admin\/jobs\/outbox-events\/[^/]+\/(?:requeue|discard)\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404 after the guards. */
const UNKNOWN = 'invalid';
/** `{"expected_version": 999999999999999}` fits many times over. */
export const OUTBOX_COMMAND_BODY_LIMIT = 1024;
const DECIMAL = /^[0-9]+$/;

/** The raw command text, or null when the body is not UTF-8 `application/json`. */
export type CommandBodyRequest = IncomingMessage & { path?: string; outboxCommand?: string | null };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** D9: an undecodable id (`%FF`) becomes a fixed unknown id instead of Express's own 400. */
export function rewriteCommandPath(url: string): string {
  const m = COMMAND_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => /^charset=(?:utf-8|"utf-8")$/i.test(param));
}

/** The body as text for the service to validate after authorization; null when unreadable. */
export function commandText(contentType: string | undefined, raw: Buffer): string | null {
  if (!isJsonMediaType(contentType)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return null;
  }
}

/** The canonical 413 for an oversized command body; also used by FEAT-ADM-01 A2 (D12). */
export function tooLarge(req: IncomingMessage, res: ServerResponse) {
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  res.writeHead(413, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(
    JSON.stringify({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Nội dung yêu cầu quá lớn',
        retryable: false,
        fields: [{ field: 'body', code: 'TOO_LONG', message: 'Rút gọn nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * D9: route-scoped reader for the requeue and discard commands, registered in `applyBodyParsers`
 * before the global JSON parser. It only reads the text (an oversized body gets the canonical 413);
 * the service parses and validates it after authorization, so a non-operator learns nothing.
 */
export function registerOutboxCommandBodyReader(app: { use: (...args: any[]) => unknown }): void {
  app.use(function outboxCommandBodyReader(
    req: CommandBodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewriteCommandPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split('?')[0];
    if (req.method !== 'POST' || !COMMAND_PATH.test(pathname)) return next();
    const length = req.headers['content-length'];
    if (
      length !== undefined &&
      DECIMAL.test(length) &&
      Number(length) > OUTBOX_COMMAND_BODY_LIMIT
    ) {
      req.resume();
      return tooLarge(req, res);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= OUTBOX_COMMAND_BODY_LIMIT) return void chunks.push(chunk);
      done = true;
      chunks.length = 0;
      tooLarge(req, res);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      req.outboxCommand = commandText(req.headers['content-type'], Buffer.concat(chunks));
      next();
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      req.outboxCommand = null;
      next();
    });
  });
}
