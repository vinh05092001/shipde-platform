/**
 * HTTP server, request body and PostgreSQL session limits for the API (TASK-FOUND-03 hardening).
 *
 * The defaults fit the self-hosted path Cloudflare (100 s origin limit) -> TLS ingress -> loopback
 * Caddy -> Nest; see infra/prod/hardening/timeout-budget.md for the whole budget.
 */
export const serverLimitDefaults = {
  /** Whole request (headers + body) must arrive within this; below Cloudflare's 100 s. */
  HTTP_REQUEST_TIMEOUT_MS: 90_000,
  /** Request headers must arrive within this. */
  HTTP_HEADERS_TIMEOUT_MS: 20_000,
  /** Idle keep-alive socket lifetime; longer than Caddy's 60 s upstream keepalive. */
  HTTP_KEEP_ALIVE_TIMEOUT_MS: 65_000,
  /** Global JSON / urlencoded body limit; upload and import routes have their own readers. */
  API_JSON_BODY_LIMIT_BYTES: 100 * 1024,
  /** Per-statement cap set on every API database session; 0 leaves the server/role default. */
  DB_STATEMENT_TIMEOUT_MS: 30_000,
  /** Idle-in-transaction cap set on every API database session; 0 leaves the default. */
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 60_000,
} as const;

export type ServerLimits = { -readonly [K in keyof typeof serverLimitDefaults]: number };

const bounds: Record<keyof ServerLimits, [number, number]> = {
  HTTP_REQUEST_TIMEOUT_MS: [1_000, 300_000],
  HTTP_HEADERS_TIMEOUT_MS: [1_000, 120_000],
  HTTP_KEEP_ALIVE_TIMEOUT_MS: [1_000, 600_000],
  API_JSON_BODY_LIMIT_BYTES: [1_024, 10 * 1024 * 1024],
  DB_STATEMENT_TIMEOUT_MS: [0, 600_000],
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: [0, 600_000],
};

/** Reads the limits from env; each invalid value is pushed to `errors` and its default is used. */
export function serverLimits(env: NodeJS.ProcessEnv, errors: string[]): ServerLimits {
  const out = { ...serverLimitDefaults } as ServerLimits;
  for (const key of Object.keys(bounds) as (keyof ServerLimits)[]) {
    const raw = env[key];
    if (raw === undefined || raw === '') continue;
    const [min, max] = bounds[key];
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
      errors.push(`${key} (must be an integer between ${min} and ${max})`);
      continue;
    }
    out[key] = value;
  }
  // Node rejects a headers timeout longer than the request timeout.
  if (out.HTTP_HEADERS_TIMEOUT_MS > out.HTTP_REQUEST_TIMEOUT_MS) {
    errors.push('HTTP_HEADERS_TIMEOUT_MS (must not exceed HTTP_REQUEST_TIMEOUT_MS)');
  }
  return out;
}

/**
 * Adds `statement_timeout` and `idle_in_transaction_session_timeout` to a PostgreSQL URL through
 * the libpq `options` parameter, which Prisma passes at connection start. A URL that already sets
 * `options` is returned unchanged so an operator value wins; 0 skips that setting.
 * Behind PgBouncer (which refuses the `options` startup parameter) set both to 0 here and set them
 * per role with ALTER ROLE instead.
 */
export function withPostgresSessionTimeouts(
  databaseUrl: string,
  timeouts: { statementTimeoutMs: number; idleInTransactionTimeoutMs: number }
): string {
  const settings: string[] = [];
  if (timeouts.statementTimeoutMs > 0) {
    settings.push(`-c statement_timeout=${timeouts.statementTimeoutMs}`);
  }
  if (timeouts.idleInTransactionTimeoutMs > 0) {
    settings.push(`-c idle_in_transaction_session_timeout=${timeouts.idleInTransactionTimeoutMs}`);
  }
  if (!settings.length || !databaseUrl) return databaseUrl;
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return databaseUrl;
  }
  if (parsed.searchParams.has('options')) return databaseUrl;
  const options = `options=${encodeURIComponent(settings.join(' '))}`;
  const hashAt = databaseUrl.indexOf('#');
  const base = hashAt === -1 ? databaseUrl : databaseUrl.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : databaseUrl.slice(hashAt);
  const joiner = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?';
  return `${base}${joiner}${options}${hash}`;
}
