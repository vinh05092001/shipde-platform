import { registerRouteJsonReader } from '../addresses/address-body-parser';

/** The reply route as Express matches it: case-insensitive, optional trailing slash. */
const REPLY_PATH = /^\/api\/v1\/support\/requests\/[^/]+\/replies\/?$/i;
/** The status route (FEAT-SUP-01 A3), matched the same way. */
const STATUS_PATH = /^\/api\/v1\/support\/requests\/[^/]+\/status\/?$/i;
/** 5000 code points at up to 12 bytes each (an escaped surrogate pair) fit with room to spare. */
export const SUPPORT_REPLY_BODY_LIMIT = 64 * 1024;

/**
 * POST support replies (FEAT-SUP-01 A2) and PATCH status (A3, whose reason follows the reply
 * limit) read their own body before the global parser, so a malformed or oversized body still
 * gets the canonical envelope with correlation_id and no-store.
 */
export function registerSupportReplyBodyParser(app: { use: (...args: any[]) => unknown }): void {
  registerRouteJsonReader(app, REPLY_PATH, SUPPORT_REPLY_BODY_LIMIT);
  registerRouteJsonReader(app, STATUS_PATH, SUPPORT_REPLY_BODY_LIMIT, 'PATCH');
}
