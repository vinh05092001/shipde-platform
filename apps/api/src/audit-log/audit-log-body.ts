import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * The shop list route and the operator route (A3 D11.6) as Express matches them: case-insensitive,
 * optional trailing slash, one path segment for the shop ID.
 */
const AUDIT_LOG_PATH = /^\/api\/v1\/(?:audit-logs|admin\/shops\/[^/]+\/audit-logs)\/?$/i;

type BodyRequest = IncomingMessage & { body?: unknown; path?: string };

/** Whether a request pathname is one of the audit log reads whose body is drained unread. */
export function isAuditLogReadPath(pathname: string): boolean {
  return AUDIT_LOG_PATH.test(pathname);
}

/**
 * The audit log reads take no request body. Register before the global JSON parser: a body sent
 * with the GET is drained unread before routing continues, and the global parser skips a finished
 * request, so a malformed or oversized body can never bypass the canonical envelope (D6).
 */
export function registerAuditLogBodySkip(app: { use: (...args: any[]) => unknown }): void {
  app.use(function auditLogBodySkip(req: BodyRequest, _res: ServerResponse, next: () => void) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!isAuditLogReadPath(pathname)) return next();
    req.body = {};
    if (req.readableEnded) return next();
    req.once('end', () => next());
    // A broken upload has no request left to answer.
    req.once('error', () => req.destroy());
    req.resume();
  });
}
