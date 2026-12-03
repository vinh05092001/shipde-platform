import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';
import { UnreadableIssueBody } from './return-issue-input';

/** The open route as Express matches it: case-insensitive, optional trailing slash. */
const OPEN_PATH = /^(\/api\/v1\/returns\/)([^/?#]+)(\/issue-cases\/?)$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404 (D7). */
const UNKNOWN = 'invalid';
/** `{"issue_type":"MISSING_ITEM"}` with generous whitespace fits many times over. */
export const ISSUE_BODY_LIMIT = 4 * 1024;

type BodyRequest = IncomingMessage & { body?: unknown };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * Route-scoped reader for `POST /api/v1/returns/{return_id}/issue-cases` (FEAT-RET-06 D7),
 * registered in `applyBodyParsers` before the global JSON parser, which it bypasses by consuming
 * the request. An undecodable id (`%FF`) becomes a fixed unknown id. An empty, malformed,
 * non-JSON, duplicate-key or oversized body is only recorded as `UnreadableIssueBody`: the guards,
 * permission, return and scope checks answer first, and the service raises the canonical 400/413
 * at the body step (D5). Oversized input is drained without being kept.
 */
export function registerReturnIssueBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function returnIssueParser(req: BodyRequest, _res: ServerResponse, next: () => void) {
    const [pathname, ...query] = (req.url ?? '').split('?');
    const match = OPEN_PATH.exec(pathname);
    if (req.method !== 'POST' || !match) return next();
    if (!decodable(match[2]))
      req.url = `${match[1]}${UNKNOWN}${match[3]}${query.length ? `?${query.join('?')}` : ''}`;
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    let tooLarge =
      declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > ISSUE_BODY_LIMIT;
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (body: unknown) => {
      if (done) return;
      done = true;
      chunks.length = 0;
      req.body = body;
      next();
    };
    req.on('data', (chunk: Buffer) => {
      if (done || tooLarge) return;
      size += chunk.length;
      if (size <= ISSUE_BODY_LIMIT) return void chunks.push(chunk);
      tooLarge = true;
      chunks.length = 0;
    });
    req.on('end', () => {
      if (tooLarge) return finish(new UnreadableIssueBody(413));
      try {
        finish(parseStatementBody(req.headers['content-type'], Buffer.concat(chunks)));
      } catch {
        finish(new UnreadableIssueBody(400));
      }
    });
    req.on('error', () => finish(new UnreadableIssueBody(400)));
  });
}
