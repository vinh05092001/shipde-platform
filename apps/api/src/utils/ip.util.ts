import { BlockList, isIP } from 'node:net';
import type { Request } from 'express';

/**
 * Client IP resolution (leak-scrape review P0-1).
 *
 * The edge (infra/prod/Caddyfile) resolves the client address once, from `CF-Connecting-IP` when the
 * request came through a trusted proxy and from the TCP peer otherwise, and overwrites a single
 * internal header with it. The API reads that one header only when its own TCP peer is a configured
 * trusted proxy; otherwise it uses the socket address. `X-Forwarded-For`, `Forwarded` and Express
 * `req.ip` are never consulted, so a client cannot choose its own rate-limit bucket.
 */
export const CLIENT_IP_HEADER = 'x-real-ip';

/** Safe default: only a proxy on the same host (the loopback Caddy edge) is trusted. */
export const DEFAULT_TRUSTED_PROXY_CIDRS: readonly string[] = ['127.0.0.1/32', '::1/128'];

let trustedProxies = buildTrustList(DEFAULT_TRUSTED_PROXY_CIDRS);

function buildTrustList(cidrs: readonly string[]): BlockList {
  const list = new BlockList();
  for (const raw of cidrs) {
    const entry = raw.trim();
    if (!entry) continue;
    const [address, prefixRaw] = entry.split('/');
    const family = isIP(address);
    if (!family) throw new Error(`Invalid trusted proxy address: ${entry}`);
    const type = family === 4 ? 'ipv4' : 'ipv6';
    const maxPrefix = family === 4 ? 32 : 128;
    const prefix = prefixRaw === undefined ? maxPrefix : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix || prefixRaw === '') {
      throw new Error(`Invalid trusted proxy prefix: ${entry}`);
    }
    list.addSubnet(address, prefix, type);
  }
  return list;
}

/** Replaces the trusted proxy ranges (called once at bootstrap from TRUSTED_PROXY_CIDRS). */
export function configureTrustedProxies(cidrs: readonly string[] = DEFAULT_TRUSTED_PROXY_CIDRS) {
  trustedProxies = buildTrustList(cidrs);
}

/** A bare IPv4/IPv6 literal, with IPv4-mapped IPv6 reduced to IPv4; anything else is rejected. */
export function normalizeIp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let candidate = value.trim();
  if (!candidate || candidate.length > 64) return undefined;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(candidate);
  if (mapped) candidate = mapped[1];
  return isIP(candidate) ? candidate.toLowerCase() : undefined;
}

function isTrustedProxy(ip: string): boolean {
  return trustedProxies.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}

export function extractClientIp(req: Request | any): string {
  const peer = normalizeIp(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress);
  if (peer) {
    if (isTrustedProxy(peer)) {
      const header = req.headers?.[CLIENT_IP_HEADER];
      // Exactly one value; a list means the edge did not overwrite the header.
      const forwarded = typeof header === 'string' ? normalizeIp(header) : undefined;
      if (forwarded) return forwarded;
    }
    return peer;
  }
  // Non-HTTP callers (unit fixtures) have no socket.
  return normalizeIp(req?.ip) ?? '127.0.0.1';
}
