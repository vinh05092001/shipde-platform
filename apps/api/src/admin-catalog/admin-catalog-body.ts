import type { IncomingMessage, ServerResponse } from 'node:http';

/** The revision list route as Express matches it: case-insensitive, optional trailing slash. */
const REVISIONS_PATH = /^\/api\/v1\/admin\/carrier-catalog\/revisions\/?$/i;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/**
 * D6: the revision list reads no request body. Registered before the global JSON parser: a body
 * sent with the GET is drained unread before routing continues, and the global parser skips a
 * finished request, so a malformed or oversized body cannot bypass the canonical envelope.
 */
export function registerAdminCatalogBodySkip(app: { use: (...args: any[]) => unknown }): void {
  app.use(function adminCatalogBodySkip(req: BodyRequest, _res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!REVISIONS_PATH.test(pathname)) return next();
    req.body = {};
    if (req.readableEnded) return next();
    req.once('end', () => next());
    // A broken upload has no request left to answer.
    req.once('error', () => req.destroy());
    req.resume();
  });
}
