import type { Server } from 'node:http';
import type { ServerLimits } from '@shipde/config';

type TimeoutLimits = Pick<
  ServerLimits,
  'HTTP_REQUEST_TIMEOUT_MS' | 'HTTP_HEADERS_TIMEOUT_MS' | 'HTTP_KEEP_ALIVE_TIMEOUT_MS'
>;

/**
 * Applies the API's socket timeouts (TASK-FOUND-03 hardening):
 * - requestTimeout: the whole request must arrive in time (slow-body clients are cut off);
 * - headersTimeout: headers must arrive in time (slowloris);
 * - keepAliveTimeout: longer than Caddy's upstream keepalive so the proxy never reuses a socket
 *   Node has just closed (which surfaces as random 502s).
 */
export function applyServerTimeouts(server: Server, limits: TimeoutLimits): void {
  server.requestTimeout = limits.HTTP_REQUEST_TIMEOUT_MS;
  server.headersTimeout = Math.min(limits.HTTP_HEADERS_TIMEOUT_MS, limits.HTTP_REQUEST_TIMEOUT_MS);
  server.keepAliveTimeout = limits.HTTP_KEEP_ALIVE_TIMEOUT_MS;
}
