import type { IncomingMessage, ServerResponse } from 'node:http';
import { commandText, tooLarge } from '../admin-jobs/outbox-command-body';

/** The revision list route as Express matches it: case-insensitive, optional trailing slash. */
const REVISIONS_PATH = /^\/api\/v1\/admin\/carrier-catalog\/revisions\/?$/i;
/** A2 row edit: `/revisions/{revision}/{kind}/{id}`. */
const ROW_PATH = /^\/api\/v1\/admin\/carrier-catalog\/revisions\/[^/]+\/[^/]+\/[^/]+\/?$/i;
/** Optional absolute-form origin, the row path prefix, three segments, then the rest of the target. */
const ROW_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/admin\/carrier-catalog\/revisions\/)([^/?#]+)\/([^/?#]+)\/([^/?#]+)(\/?(?:[?#].*)?)$/is;
const PUBLISH_PATH = /^\/api\/v1\/admin\/carrier-catalog\/revisions\/[^/]+\/publish\/?$/i;
const PUBLISH_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/admin\/carrier-catalog\/revisions\/)([^/?#]+)(\/publish\/?(?:[?#].*)?)$/is;
/** Decodes cleanly and matches no revision, kind or row, so the service answers its own 404. */
const UNKNOWN = 'invalid';
/** A2 D12: a row edit with a 2000-character description and every other field fits. */
export const ADMIN_CATALOG_BODY_LIMIT = 4096;
const DECIMAL = /^[0-9]+$/;

/** The raw write body, or null when it is not UTF-8 `application/json` (D12). */
export type CatalogBodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  adminCatalogBody?: string | null;
};

function decoded(segment: string): string {
  try {
    decodeURIComponent(segment);
    return segment;
  } catch {
    return UNKNOWN;
  }
}

/** D12: an undecodable row path segment (`%FF`) becomes a fixed unknown value, not Express's 400. */
export function rewriteRowPath(url: string): string {
  const m = ROW_TARGET.exec(url);
  if (!m) return url;
  return `${m[1]}${decoded(m[2])}/${decoded(m[3])}/${decoded(m[4])}${m[5]}`;
}

function drain(req: CatalogBodyRequest, next: () => void) {
  req.body = {};
  if (req.readableEnded) return next();
  req.once('end', () => next());
  // A broken upload has no request left to answer.
  req.once('error', () => req.destroy());
  req.resume();
}

function read(req: CatalogBodyRequest, res: ServerResponse, next: () => void) {
  const length = req.headers['content-length'];
  if (length !== undefined && DECIMAL.test(length) && Number(length) > ADMIN_CATALOG_BODY_LIMIT) {
    req.resume();
    return tooLarge(req, res);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size <= ADMIN_CATALOG_BODY_LIMIT) return void chunks.push(chunk);
    done = true;
    chunks.length = 0;
    tooLarge(req, res);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    req.body = {};
    req.adminCatalogBody = commandText(req.headers['content-type'], Buffer.concat(chunks));
    next();
  });
  req.on('error', () => {
    if (done) return;
    done = true;
    req.adminCatalogBody = null;
    next();
  });
}

/**
 * D6 and D12, registered before the global JSON parser. POST to the revision list (create a draft)
 * POST to publish, and PATCH of a row keep the body text, up to the limit, for the service to parse after
 * authorization; any other request to the list route has its body drained unread. The global parser
 * skips a finished request, so a malformed or oversized body cannot bypass the canonical envelope.
 */
export function registerAdminCatalogBodySkip(app: { use: (...args: any[]) => unknown }): void {
  app.use(function adminCatalogBody(
    req: CatalogBodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) {
      req.url = rewriteRowPath(req.url);
      if (req.method === 'POST') {
        req.url = req.url.replace(
          PUBLISH_TARGET,
          (_, prefix: string, revision: string, suffix: string) =>
            `${prefix}${decoded(revision)}${suffix}`
        );
      }
    }
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = (req.url ?? req.path ?? '')
      .replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '')
      .split('?')[0];
    if (req.method === 'PATCH' && ROW_PATH.test(pathname)) return read(req, res, next);
    if (req.method === 'POST' && PUBLISH_PATH.test(pathname)) return read(req, res, next);
    if (!REVISIONS_PATH.test(pathname)) return next();
    if (req.method === 'POST') return read(req, res, next);
    drain(req, next);
  });
}
