/**
 * @shipde/config
 * Shared workspace configuration, environment validation, correlation, and structured logging.
 */
import { resolve } from 'node:path';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { viettelPostOrigin } from './viettel-post.js';
export { viettelPostOrigin, VTP_PRODUCTION } from './viettel-post.js';
import { jtOrigin } from './jt.js';
export { jtOrigin, JT_PRODUCTION, JT_SANDBOX } from './jt.js';
import { ghnOrigin, ghnPartnerSettings, type GhnPartnerSettings } from './ghn.js';
export { ghnPartner, ghnPartnerSettings, type GhnPartnerSettings } from './ghn.js';
import { ghtkOrigin } from './ghtk.js';
export { ghtkOrigin, GHTK_STAGING, GHTK_PRODUCTION } from './ghtk.js';
export { ghnOrigin, GHN_STAGING, GHN_PRODUCTION } from './ghn.js';
import { attachmentDefaults, attachmentLimits } from './attachments.js';
export { ATTACHMENT_DISALLOWED_EXTENSIONS } from './attachments.js';
import { draftLimits } from './drafts.js';
import { billingRenewalLimits } from './billing.js';
export { resolveBillingRenewalEnabled } from './billing.js';
import { serverLimits, type ServerLimits } from './server-limits.js';
export {
  serverLimitDefaults,
  serverLimits,
  withPostgresSessionTimeouts,
  type ServerLimits,
} from './server-limits.js';
export { DEFAULT_FORM_DRAFT_TTL_DAYS, resolveFormDraftTtlMs } from './drafts.js';

export const WORKSPACE_ENV = {
  DEFAULT_NODE_VERSION: '24',
  DEFAULT_PNPM_VERSION: '11.23.0',
  DEFAULT_TIMEZONE: 'Asia/Ho_Chi_Minh',
  DEFAULT_CURRENCY: 'VND',
  DEFAULT_RBAC_SEED_RETRY_INTERVAL_MS: 1000,
  DEFAULT_RBAC_SEED_MAX_ATTEMPTS: 10,
  DEFAULT_RBAC_SEED_BACKOFF_FACTOR: 1.5,
  ...attachmentDefaults,
} as const;

export type WorkspaceEnvironment = typeof WORKSPACE_ENV;

export type EnvironmentMode = 'development' | 'production' | 'test';
export type CarrierMode = 'disabled' | 'mock' | 'live';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

import { deliverySettings, type DeliverySettings } from './delivery.js';
export type { DeliverySettings, OtpChannelName } from './delivery.js';
export * from './smtp.js';

export const TRACKING_POLL_INTERVAL_MS = 120_000;
export const DEFAULT_TRACKING_POLL = {
  TRACKING_POLL_BATCH_SIZE: 50,
  TRACKING_POLL_MAX_BATCHES: 10,
  TRACKING_POLL_RUN_BUDGET_MS: 100_000,
  TRACKING_POLL_CARRIER_CONCURRENCY: 4,
  TRACKING_POLL_CARRIER_RPS: 5,
};
export type TrackingPollConfig = typeof DEFAULT_TRACKING_POLL;

export interface AppConfig
  extends DeliverySettings,
    GhnPartnerSettings,
    Partial<TrackingPollConfig> {
  NODE_ENV: EnvironmentMode;
  PORT: number;
  /**
   * Interface the API and worker health listeners bind to. Production defaults to loopback so
   * direct access never depends on the host firewall; undefined keeps every interface (local).
   */
  LISTEN_HOST?: string;
  METRICS_PORT?: number;
  WORKER_HEALTH_PORT: number;
  DATABASE_URL: string;
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASSWORD?: string;
  S3_ENDPOINT: string;
  S3_REGION: string;
  S3_ACCESS_KEY: string;
  S3_SECRET_KEY: string;
  S3_BUCKET: string;
  S3_FORCE_PATH_STYLE: boolean;
  CARRIER_MODE: CarrierMode;
  GHN_API_BASE_URL?: string;
  VTP_API_BASE_URL?: string;
  JT_API_BASE_URL?: string;
  JT_API_ACCOUNT?: string;
  JT_PRIVATE_KEY?: string;
  GHTK_API_BASE_URL?: string;
  GHTK_CLIENT_SOURCE?: string;
  LOG_LEVEL: LogLevel;
  /** HMAC secret for access-token signing (FEAT-AUTH-03). Required in production (>= 32 chars). */
  AUTH_TOKEN_SECRET?: string;
  /** Access token TTL in seconds (default 43200 = 12h). */
  AUTH_TOKEN_TTL_SECONDS: number;
  /** Passwordless OTP login alternative (SCR-AUTH-01 "if configured"); default false. */
  AUTH_LOGIN_OTP_ENABLED: boolean;
  /** Password reset token TTL in seconds */
  PASSWORD_RESET_TTL_SECONDS: number;
  /** Frontend URL for building links in emails/SMS */
  FRONTEND_URL: string;
  /** HMAC secret for audit log identifier hashes. Required in production. */
  AUDIT_IDENTIFIER_HMAC_KEY: string;
  /** Number of trusted reverse proxies for Express 'trust proxy'. Defaults to 0. */
  TRUST_PROXY_HOPS: number;
  /**
   * Proxy CIDRs whose `X-Real-IP` header the API believes (leak-scrape P0-1). Every other peer is
   * identified by its socket address. Comma-separated in env; default loopback only.
   */
  TRUSTED_PROXY_CIDRS?: string[];
  /** Dedicated encryption key for MFA factor seeds at rest (FEAT-AUTH-05). Required in production (>= 32 chars). */
  MFA_ENCRYPTION_KEY?: string;
  /** Initial retry interval for RBAC platform seed in ms */
  RBAC_SEED_RETRY_INTERVAL_MS?: number;
  /** Maximum retry attempts for RBAC platform seed */
  RBAC_SEED_MAX_ATTEMPTS?: number;
  /** Backoff multiplier for RBAC platform seed */
  RBAC_SEED_BACKOFF_FACTOR?: number;
  /** Maximum import file size in bytes (FEAT-COM-04) */
  MAX_IMPORT_FILE_SIZE_BYTES: number;
  /** Allowed MIME types for uploaded imports (FEAT-COM-04) */
  ALLOWED_IMPORT_MIME_TYPES: string[];
  /** Whether the malware scanner verification is enabled (FEAT-COM-04) */
  MALWARE_SCANNER_ENABLED: boolean;
  /** Maximum number of records permitted in a single export file (FEAT-COM-05). Default 10000, bounded 1..1000000. */
  EXPORT_MAX_ROWS?: number;
  /** Time-to-live for generated export files in seconds (FEAT-COM-05). Default 86400 (24h). */
  EXPORT_JOB_TTL_SECONDS?: number;
  /** Current business/data rule version embedded in export metadata (FEAT-COM-05). Default 'RULES_V1_2026'. */
  EXPORT_RULE_VERSION?: string;
  /** HTTP server, body and database session limits (TASK-FOUND-03 hardening); always set by validateConfig. */
  SERVER_LIMITS?: ServerLimits;
  /** Maximum allowed size in bytes for attachment uploads (FEAT-COM-06). Default 10MB (10485760). */
  MAX_ATTACHMENT_SIZE_BYTES: number;
  /** Default retention period in days for evidence attachments (FEAT-COM-06). Default 90 days. */
  ATTACHMENT_DEFAULT_RETENTION_DAYS: number;
  /** Maximum number of items accepted in a single bulk action batch (FEAT-COM-03). Default 100, bounded 1..1000. */
  BULK_ACTION_MAX_ITEMS: number;
  /** Days a form draft lives from its latest save (FEAT-COM-08 D3). Default 7, bounded 1..90. */
  FORM_DRAFT_TTL_DAYS?: number;
  /** FEAT-BIL-03 D10: prepaid renewal is open. Defaults to false in production, true otherwise. */
  BILLING_RENEWAL_ENABLED?: boolean;
  /** FEAT-COM-09 D5/D6 validated notification delivery & retention configuration */
  NOTIFICATION_EMAIL_PROVIDER_MODE?: 'unconfigured' | 'smtp';
  NOTIFICATION_EMAIL_LOOKUP_SUPPORTED?: boolean;
  NOTIFICATION_EMAIL_MAX_ATTEMPTS?: number;
  NOTIFICATION_EMAIL_BACKOFF_MS?: number[];
  NOTIFICATION_LIST_DEFAULT_LIMIT?: number;
  NOTIFICATION_LIST_MAX_LIMIT?: number;
  CARRIER_WEBHOOK_RETENTION_DAYS?: number;
  NOTIFICATION_RETENTION_DAYS?: number;
  NOTIFICATION_DIGEST_HOUR_LOCAL?: number;
  NOTIFICATION_ESCALATION_HOURS?: number[];
  NOTIFICATION_CLAIM_REMINDER_HOURS?: number[];
}

export interface NotificationDeliveryConfig {
  emailProviderMode: 'unconfigured' | 'smtp';
  emailLookupSupported: boolean;
  emailMaxAttempts: number;
  emailBackoffMs: number[];
  listDefaultLimit: number;
  listMaxLimit: number;
  retentionDays: number;
  digestHourLocal: number;
  escalationHours: number[];
  claimReminderHours: number[];
}

export function resolveNotificationDeliveryConfig(
  config?: Partial<AppConfig>
): NotificationDeliveryConfig {
  return {
    emailProviderMode: config?.NOTIFICATION_EMAIL_PROVIDER_MODE ?? 'unconfigured',
    emailLookupSupported: config?.NOTIFICATION_EMAIL_LOOKUP_SUPPORTED ?? false,
    emailMaxAttempts: config?.NOTIFICATION_EMAIL_MAX_ATTEMPTS ?? 3,
    emailBackoffMs: config?.NOTIFICATION_EMAIL_BACKOFF_MS ?? [1000, 5000, 30000],
    listDefaultLimit: config?.NOTIFICATION_LIST_DEFAULT_LIMIT ?? 20,
    listMaxLimit: config?.NOTIFICATION_LIST_MAX_LIMIT ?? 100,
    retentionDays: config?.NOTIFICATION_RETENTION_DAYS ?? 90,
    digestHourLocal: config?.NOTIFICATION_DIGEST_HOUR_LOCAL ?? 8,
    escalationHours: config?.NOTIFICATION_ESCALATION_HOURS ?? [4, 12, 24],
    claimReminderHours: config?.NOTIFICATION_CLAIM_REMINDER_HOURS ?? [48, 24, 6],
  };
}

export function resolveEnvironmentMode(env: NodeJS.ProcessEnv = process.env): EnvironmentMode {
  const mode = env.NODE_ENV;
  return mode === 'development' || mode === 'test' ? mode : 'production';
}

export function isProductionEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveEnvironmentMode(env) === 'production';
}

export function loadLocalEnvFiles(service: string, moduleDirectory: string): void {
  if (process.env.NODE_ENV === undefined && process.argv.includes('--development')) {
    process.env.NODE_ENV = 'development';
  }
  if (isProductionEnvironment()) return;

  const files = new Set([
    resolve(process.cwd(), '../../.env'),
    resolve(moduleDirectory, '../../.env'),
    resolve(moduleDirectory, '../../../.env'),
    resolve(process.cwd(), '.env'),
  ]);
  for (const file of files) {
    try {
      process.loadEnvFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          formatStructuredLog({ level: 'warn', service, message: 'Failed to load local .env file' })
        );
      }
    }
  }
}

export function allowsDevDefaults(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.NODE_ENV === 'test' || (env.NODE_ENV === 'development' && env.ALLOW_DEV_DEFAULTS === '1')
  );
}

const DEV_AUDIT_KEY = 'default-dev-audit-hmac-key-override-32-chars';
const DEV_MFA_KEY = 'shipde_dev_mfa_encryption_key_32bytes_aes256gcm_secret!';

export function resolveAuditIdentifierHmacKey(
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const key = env.AUDIT_IDENTIFIER_HMAC_KEY;
  if (allowsDevDefaults(env)) return key?.trim() ? key : DEV_AUDIT_KEY;
  return key && key.trim().length >= 32 && key.trim() !== DEV_AUDIT_KEY ? key : undefined;
}

export function isCarrierVaultKey(key: string | undefined): key is string {
  return key !== undefined && /^[a-f0-9]{64}$/i.test(key);
}

export class ConfigValidationError extends Error {
  public readonly invalidFields: string[];

  constructor(invalidFields: string[], message?: string) {
    super(message || `Configuration validation failed for fields: ${invalidFields.join(', ')}`);
    this.name = 'ConfigValidationError';
    this.invalidFields = invalidFields;
  }
}

function parseStrictPort(val: string | undefined, defaultVal: number): number | null {
  if (val === undefined || val === '') return defaultVal;
  if (!/^\d+$/.test(val)) return null;
  const num = Number(val);
  if (!Number.isSafeInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

/**
 * Canonical text of an IP literal: IPv4 as given (Node accepts only dotted decimal), IPv6
 * compressed and lowercase, so every spelling of one address compares equal. Returns undefined
 * for anything that is not a plain IP literal (hostnames, IPv6 zone ids such as `%eth0`).
 */
function normalizeIp(raw: string): { family: 4 | 6; address: string } | undefined {
  const family = isIP(raw);
  if (family === 4) return { family, address: raw };
  if (family !== 6) return undefined;
  try {
    const host = new URL(`http://[${raw}]/`).hostname;
    return { family, address: host.slice(1, -1) };
  } catch {
    return undefined;
  }
}

/** `0.0.0.0`, `::` and the IPv4-mapped `::ffff:0.0.0.0`, in any spelling once normalized. */
const UNSPECIFIED_ADDRESSES = new Set(['0.0.0.0', '::', '::ffff:0:0']);

/**
 * GOAL-PRODUCTION-READINESS-1: the API and worker sit behind Caddy on the same host, so production
 * binds loopback unless `LISTEN_HOST` names one specific private interface address. Any spelling
 * of an unspecified (wildcard) address, a hostname or a zone id is rejected in production, so a
 * firewall that failed to load can never expose the private ports. Development and test keep the
 * previous all-interfaces default.
 */
function resolveListenHost(
  raw: string | undefined,
  mode: EnvironmentMode,
  invalidFields: string[]
): string | undefined {
  const production = mode === 'production';
  if (raw === undefined || raw === '') return production ? '127.0.0.1' : undefined;
  const ip = normalizeIp(raw);
  if (!ip || (production && UNSPECIFIED_ADDRESSES.has(ip.address))) {
    invalidFields.push(
      production
        ? 'LISTEN_HOST (must be one specific IP address; wildcards are refused in production)'
        : 'LISTEN_HOST (must be an IP address)'
    );
    return production ? '127.0.0.1' : undefined;
  }
  return ip.address;
}

/**
 * Validates runtime environment configuration fail-closed.
 * Guarantees that sensitive values are NEVER exposed in error messages.
 */
export function validateConfig(
  rawEnv: NodeJS.ProcessEnv = process.env,
  service: 'api' | 'worker' = 'api'
): AppConfig {
  const invalidFields: string[] = [];

  const NODE_ENV = resolveEnvironmentMode(rawEnv);
  if (rawEnv.NODE_ENV?.trim() && rawEnv.NODE_ENV !== NODE_ENV) {
    invalidFields.push('NODE_ENV (must be development, production, or test)');
  }
  const allowDevDefaults = allowsDevDefaults(rawEnv);

  const portParsed = parseStrictPort(rawEnv.PORT, 3001);
  if (portParsed === null) {
    invalidFields.push(
      'PORT (must be a valid port number 1-65535 without trailing characters or whitespace)'
    );
  }
  const PORT = portParsed ?? 3001;

  const metricsPort = parseStrictPort(rawEnv.METRICS_PORT, 0);
  if (metricsPort === null || metricsPort === PORT) {
    invalidFields.push('METRICS_PORT (must be blank or a valid port distinct from PORT)');
  }

  const workerHealthPortParsed = parseStrictPort(rawEnv.WORKER_HEALTH_PORT, 3002);
  if (workerHealthPortParsed === null) {
    invalidFields.push(
      'WORKER_HEALTH_PORT (must be a valid port number 1-65535 without trailing characters or whitespace)'
    );
  }
  const WORKER_HEALTH_PORT = workerHealthPortParsed ?? 3002;

  const LISTEN_HOST = resolveListenHost(rawEnv.LISTEN_HOST, NODE_ENV, invalidFields);

  const databaseUrlRaw = rawEnv.DATABASE_URL;
  if (!databaseUrlRaw) {
    invalidFields.push('DATABASE_URL (must be a valid postgresql:// connection string)');
  } else {
    try {
      const parsedUrl = new URL(databaseUrlRaw);
      if (parsedUrl.protocol !== 'postgresql:' && parsedUrl.protocol !== 'postgres:') {
        invalidFields.push('DATABASE_URL (protocol must be postgresql: or postgres:)');
      } else if (!parsedUrl.hostname || parsedUrl.hostname.trim().length === 0) {
        invalidFields.push('DATABASE_URL (must specify a valid host)');
      }
    } catch {
      invalidFields.push('DATABASE_URL (must be a valid postgresql:// connection string)');
    }
  }
  const DATABASE_URL = databaseUrlRaw || '';

  if (NODE_ENV === 'production') {
    if (!isCarrierVaultKey(rawEnv.CARRIER_VAULT_KEY)) {
      invalidFields.push(
        'CARRIER_VAULT_KEY (required in production with exactly 64 hex characters)'
      );
    }
    if (!rawEnv.REDIS_HOST || rawEnv.REDIS_HOST.trim().length === 0) {
      invalidFields.push('REDIS_HOST (required in production)');
    }
    if (!rawEnv.REDIS_PORT || rawEnv.REDIS_PORT.trim().length === 0) {
      invalidFields.push('REDIS_PORT (required in production)');
    }
    if (!rawEnv.S3_ENDPOINT || rawEnv.S3_ENDPOINT.trim().length === 0) {
      invalidFields.push('S3_ENDPOINT (required in production)');
    }
    if (!rawEnv.S3_REGION || rawEnv.S3_REGION.trim().length === 0) {
      invalidFields.push('S3_REGION (required in production)');
    }
    if (!rawEnv.S3_ACCESS_KEY || rawEnv.S3_ACCESS_KEY.trim().length === 0) {
      invalidFields.push('S3_ACCESS_KEY (required in production)');
    }
    if (!rawEnv.S3_SECRET_KEY || rawEnv.S3_SECRET_KEY.trim().length === 0) {
      invalidFields.push('S3_SECRET_KEY (required in production)');
    }
    if (!rawEnv.S3_BUCKET || rawEnv.S3_BUCKET.trim().length === 0) {
      invalidFields.push('S3_BUCKET (required in production)');
    }
  }

  const REDIS_HOST = rawEnv.REDIS_HOST || 'localhost';
  if (!REDIS_HOST || REDIS_HOST.trim().length === 0) {
    invalidFields.push('REDIS_HOST (cannot be empty)');
  }

  const redisPortParsed = parseStrictPort(rawEnv.REDIS_PORT, 6379);
  if (redisPortParsed === null) {
    invalidFields.push(
      'REDIS_PORT (must be a valid port number 1-65535 without trailing characters or whitespace)'
    );
  }
  const REDIS_PORT = redisPortParsed ?? 6379;

  const REDIS_PASSWORD = rawEnv.REDIS_PASSWORD || undefined;

  const S3_ENDPOINT = rawEnv.S3_ENDPOINT || 'http://localhost:9000';
  try {
    const parsedS3 = new URL(S3_ENDPOINT);
    if (parsedS3.protocol !== 'http:' && parsedS3.protocol !== 'https:') {
      invalidFields.push('S3_ENDPOINT (must start with http:// or https://)');
    } else if (!parsedS3.hostname || parsedS3.hostname.trim().length === 0) {
      invalidFields.push('S3_ENDPOINT (must specify a valid host)');
    }
  } catch {
    invalidFields.push('S3_ENDPOINT (must be a valid, parseable URL)');
  }

  const S3_REGION = rawEnv.S3_REGION || 'us-east-1';

  const rawAccessKey = rawEnv['S3_ACCESS_KEY'];
  if (NODE_ENV !== 'production' && (!rawAccessKey || rawAccessKey.trim().length === 0)) {
    invalidFields.push('S3_ACCESS_KEY (cannot be empty)');
  }
  const S3_ACCESS_KEY = rawAccessKey || '';

  const rawSecretKey = rawEnv['S3_SECRET_KEY'];
  if (NODE_ENV !== 'production' && (!rawSecretKey || rawSecretKey.trim().length === 0)) {
    invalidFields.push('S3_SECRET_KEY (cannot be empty)');
  }
  const S3_SECRET_KEY = rawSecretKey || '';

  const S3_BUCKET = rawEnv.S3_BUCKET || 'shipde-local';

  const s3ForcePathStyleRaw = rawEnv.S3_FORCE_PATH_STYLE;
  if (
    s3ForcePathStyleRaw !== undefined &&
    s3ForcePathStyleRaw !== 'true' &&
    s3ForcePathStyleRaw !== 'false'
  ) {
    invalidFields.push('S3_FORCE_PATH_STYLE (must be explicit true or false)');
  }
  const S3_FORCE_PATH_STYLE =
    s3ForcePathStyleRaw === undefined ? true : s3ForcePathStyleRaw === 'true';

  const carrierModeRaw = (rawEnv.CARRIER_MODE || 'disabled').toLowerCase();
  if (!['disabled', 'mock', 'live'].includes(carrierModeRaw)) {
    invalidFields.push('CARRIER_MODE (must be disabled, mock, or live)');
  }
  // Production must strictly reject mock mode
  if (NODE_ENV === 'production' && carrierModeRaw === 'mock') {
    invalidFields.push('CARRIER_MODE (mock mode is strictly prohibited in production)');
  }
  const CARRIER_MODE = carrierModeRaw as CarrierMode;
  const VTP_API_BASE_URL = viettelPostOrigin(rawEnv.VTP_API_BASE_URL);
  if (!VTP_API_BASE_URL)
    invalidFields.push('VTP_API_BASE_URL (must be a Viettel Post partner origin)');
  const JT_API_BASE_URL = jtOrigin(rawEnv.JT_API_BASE_URL);
  if (!JT_API_BASE_URL) invalidFields.push('JT_API_BASE_URL (must be a J&T gateway origin)');
  const GHTK_API_BASE_URL = ghtkOrigin(rawEnv.GHTK_API_BASE_URL);
  if (!GHTK_API_BASE_URL) invalidFields.push('GHTK_API_BASE_URL (must be a GHTK service origin)');
  const GHTK_CLIENT_SOURCE = rawEnv.GHTK_CLIENT_SOURCE?.trim() || undefined;
  if (GHTK_CLIENT_SOURCE && !/^[\x21-\x7e]+$/.test(GHTK_CLIENT_SOURCE))
    invalidFields.push('GHTK_CLIENT_SOURCE (must be a printable partner code)');
  const GHN_API_BASE_URL = ghnOrigin(rawEnv.GHN_API_BASE_URL);
  if (!GHN_API_BASE_URL) invalidFields.push('GHN_API_BASE_URL (must be a GHN gateway origin)');

  const logLevelRaw = (rawEnv.LOG_LEVEL || 'info').toLowerCase();
  if (!['debug', 'info', 'warn', 'error'].includes(logLevelRaw)) {
    invalidFields.push('LOG_LEVEL (must be debug, info, warn, or error)');
  }
  const LOG_LEVEL = logLevelRaw as LogLevel;

  // --- FEAT-AUTH-03: session token secret + TTL + OTP login gate ---
  const authTokenSecretRaw = rawEnv.AUTH_TOKEN_SECRET;
  if (!allowDevDefaults && (!authTokenSecretRaw || authTokenSecretRaw.trim().length < 32)) {
    invalidFields.push('AUTH_TOKEN_SECRET (requires a configured key of at least 32 characters)');
  }
  const AUTH_TOKEN_SECRET = authTokenSecretRaw || undefined;

  const authTokenTtlRaw = rawEnv.AUTH_TOKEN_TTL_SECONDS;
  let authTokenTtlParsed: number | null = 43200;
  if (authTokenTtlRaw !== undefined && authTokenTtlRaw !== '') {
    if (!/^\d+$/.test(authTokenTtlRaw)) {
      authTokenTtlParsed = null;
    } else {
      const ttlNum = Number(authTokenTtlRaw);
      if (!Number.isSafeInteger(ttlNum) || ttlNum < 60 || ttlNum > 30 * 24 * 3600) {
        authTokenTtlParsed = null;
      } else {
        authTokenTtlParsed = ttlNum;
      }
    }
  }
  if (authTokenTtlParsed === null) {
    invalidFields.push(
      'AUTH_TOKEN_TTL_SECONDS (must be an integer number of seconds between 60 and 2592000 when provided)'
    );
  }
  const AUTH_TOKEN_TTL_SECONDS = authTokenTtlParsed ?? 43200;

  const authLoginOtpRaw = rawEnv.AUTH_LOGIN_OTP_ENABLED;
  if (authLoginOtpRaw !== undefined && authLoginOtpRaw !== 'true' && authLoginOtpRaw !== 'false') {
    invalidFields.push('AUTH_LOGIN_OTP_ENABLED (must be explicit true or false)');
  }
  const AUTH_LOGIN_OTP_ENABLED = authLoginOtpRaw === 'true';

  // --- FEAT-AUTH-05: dedicated MFA encryption key ---
  const mfaEncryptionKeyRaw = rawEnv.MFA_ENCRYPTION_KEY;
  if (
    !allowDevDefaults &&
    (!mfaEncryptionKeyRaw ||
      mfaEncryptionKeyRaw.trim().length < 32 ||
      mfaEncryptionKeyRaw.trim() === DEV_MFA_KEY)
  ) {
    invalidFields.push('MFA_ENCRYPTION_KEY (requires a configured key of at least 32 characters)');
  }
  const MFA_ENCRYPTION_KEY = mfaEncryptionKeyRaw || undefined;

  const passwordResetTtlRaw = rawEnv.PASSWORD_RESET_TTL_SECONDS || '3600';
  const PASSWORD_RESET_TTL_SECONDS = parseInt(passwordResetTtlRaw, 10);
  if (isNaN(PASSWORD_RESET_TTL_SECONDS) || PASSWORD_RESET_TTL_SECONDS <= 0) {
    invalidFields.push('PASSWORD_RESET_TTL_SECONDS (must be positive number)');
  }

  const AUDIT_IDENTIFIER_HMAC_KEY = resolveAuditIdentifierHmacKey(rawEnv);
  if (!AUDIT_IDENTIFIER_HMAC_KEY) {
    invalidFields.push(
      'AUDIT_IDENTIFIER_HMAC_KEY (requires a configured key of at least 32 characters)'
    );
  }

  const trustProxyRaw = rawEnv.TRUST_PROXY_HOPS;
  let TRUST_PROXY_HOPS = 0;
  if (trustProxyRaw !== undefined && trustProxyRaw !== '') {
    const hopsParsed = parseInt(trustProxyRaw, 10);
    if (isNaN(hopsParsed) || hopsParsed < 0) {
      invalidFields.push('TRUST_PROXY_HOPS (must be a non-negative integer)');
    } else {
      TRUST_PROXY_HOPS = hopsParsed;
    }
  }

  const TRUSTED_PROXY_CIDRS = (rawEnv.TRUSTED_PROXY_CIDRS ?? '127.0.0.1/32,::1/128')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (
    TRUSTED_PROXY_CIDRS.some(
      (entry) =>
        !/^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]*:[0-9a-fA-F:.]*)(?:\/\d{1,3})?$/.test(entry)
    )
  ) {
    invalidFields.push('TRUSTED_PROXY_CIDRS (comma-separated IPv4/IPv6 addresses or CIDRs)');
  }

  // Only a missing value gets the default; an empty one is a configuration error.
  if (rawEnv.FRONTEND_URL !== undefined && rawEnv.FRONTEND_URL.trim() === '') {
    invalidFields.push('FRONTEND_URL (cannot be empty)');
  }
  const FRONTEND_URL =
    rawEnv.FRONTEND_URL ||
    (NODE_ENV === 'production' ? 'https://shipde.vn' : 'http://localhost:3000');

  const rbacRetryIntervalRaw = rawEnv.RBAC_SEED_RETRY_INTERVAL_MS;
  let RBAC_SEED_RETRY_INTERVAL_MS: number = WORKSPACE_ENV.DEFAULT_RBAC_SEED_RETRY_INTERVAL_MS;
  if (rbacRetryIntervalRaw !== undefined && rbacRetryIntervalRaw !== '') {
    if (!/^\d+$/.test(rbacRetryIntervalRaw)) {
      invalidFields.push('RBAC_SEED_RETRY_INTERVAL_MS (must be a positive integer)');
    } else {
      const parsed = Number(rbacRetryIntervalRaw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        invalidFields.push('RBAC_SEED_RETRY_INTERVAL_MS (must be a positive integer)');
      } else {
        RBAC_SEED_RETRY_INTERVAL_MS = parsed;
      }
    }
  }

  const rbacMaxAttemptsRaw = rawEnv.RBAC_SEED_MAX_ATTEMPTS;
  let RBAC_SEED_MAX_ATTEMPTS: number = WORKSPACE_ENV.DEFAULT_RBAC_SEED_MAX_ATTEMPTS;
  if (rbacMaxAttemptsRaw !== undefined && rbacMaxAttemptsRaw !== '') {
    if (!/^\d+$/.test(rbacMaxAttemptsRaw)) {
      invalidFields.push('RBAC_SEED_MAX_ATTEMPTS (must be a positive integer)');
    } else {
      const parsed = Number(rbacMaxAttemptsRaw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        invalidFields.push('RBAC_SEED_MAX_ATTEMPTS (must be a positive integer)');
      } else {
        RBAC_SEED_MAX_ATTEMPTS = parsed;
      }
    }
  }

  const rbacBackoffFactorRaw = rawEnv.RBAC_SEED_BACKOFF_FACTOR;
  let RBAC_SEED_BACKOFF_FACTOR: number = WORKSPACE_ENV.DEFAULT_RBAC_SEED_BACKOFF_FACTOR;
  if (rbacBackoffFactorRaw !== undefined && rbacBackoffFactorRaw !== '') {
    if (!/^\d+(\.\d+)?$/.test(rbacBackoffFactorRaw)) {
      invalidFields.push('RBAC_SEED_BACKOFF_FACTOR (must be a positive number >= 1.0)');
    } else {
      const parsed = Number(rbacBackoffFactorRaw);
      if (Number.isNaN(parsed) || parsed < 1.0) {
        invalidFields.push('RBAC_SEED_BACKOFF_FACTOR (must be a positive number >= 1.0)');
      } else {
        RBAC_SEED_BACKOFF_FACTOR = parsed;
      }
    }
  }

  const maxImportSizeRaw = rawEnv.MAX_IMPORT_FILE_SIZE_BYTES;
  let MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB default
  if (maxImportSizeRaw !== undefined && maxImportSizeRaw !== '') {
    if (!/^\d+$/.test(maxImportSizeRaw)) {
      invalidFields.push('MAX_IMPORT_FILE_SIZE_BYTES (must be a positive integer)');
    } else {
      const parsed = Number(maxImportSizeRaw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        invalidFields.push('MAX_IMPORT_FILE_SIZE_BYTES (must be a positive integer)');
      } else {
        MAX_IMPORT_FILE_SIZE_BYTES = parsed;
      }
    }
  }

  const allowedMimeTypesRaw = rawEnv.ALLOWED_IMPORT_MIME_TYPES;
  let ALLOWED_IMPORT_MIME_TYPES = ['text/csv', 'text/plain'];
  if (allowedMimeTypesRaw !== undefined && allowedMimeTypesRaw !== '') {
    const list = allowedMimeTypesRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (list.length === 0) {
      invalidFields.push('ALLOWED_IMPORT_MIME_TYPES (must contain at least one valid MIME type)');
    } else {
      ALLOWED_IMPORT_MIME_TYPES = list;
    }
  }

  const malwareScannerEnabledRaw = rawEnv.MALWARE_SCANNER_ENABLED;
  let MALWARE_SCANNER_ENABLED = true;
  if (malwareScannerEnabledRaw !== undefined && malwareScannerEnabledRaw !== '') {
    if (malwareScannerEnabledRaw === 'false' || malwareScannerEnabledRaw === '0') {
      MALWARE_SCANNER_ENABLED = false;
    } else if (malwareScannerEnabledRaw === 'true' || malwareScannerEnabledRaw === '1') {
      MALWARE_SCANNER_ENABLED = true;
    } else {
      invalidFields.push('MALWARE_SCANNER_ENABLED (must be boolean true or false)');
    }
  }
  const attachmentConfig = attachmentLimits(rawEnv, invalidFields);
  const draftConfig = draftLimits(rawEnv, invalidFields);
  const billingConfig = billingRenewalLimits(rawEnv, invalidFields);
  const SERVER_LIMITS = serverLimits(rawEnv, invalidFields);
  // --- FEAT-COM-03: Bulk action max items ---
  const bulkActionMaxItemsRaw = rawEnv.BULK_ACTION_MAX_ITEMS;
  let bulkActionMaxItemsParsed: number | null = 100;
  if (bulkActionMaxItemsRaw !== undefined && bulkActionMaxItemsRaw !== '') {
    if (!/^\d+$/.test(bulkActionMaxItemsRaw)) {
      bulkActionMaxItemsParsed = null;
    } else {
      const maxNum = Number(bulkActionMaxItemsRaw);
      if (!Number.isSafeInteger(maxNum) || maxNum < 1 || maxNum > 1000) {
        bulkActionMaxItemsParsed = null;
      } else {
        bulkActionMaxItemsParsed = maxNum;
      }
    }
  }
  if (bulkActionMaxItemsParsed === null) {
    invalidFields.push(
      'BULK_ACTION_MAX_ITEMS (must be an integer between 1 and 1000 when provided)'
    );
  }
  const BULK_ACTION_MAX_ITEMS = bulkActionMaxItemsParsed ?? 100;
  // --- FEAT-COM-09 D5/D6: Notification delivery, pagination & retention configuration ---
  const notifEmailModeRaw = rawEnv.NOTIFICATION_EMAIL_PROVIDER_MODE || 'unconfigured';
  if (notifEmailModeRaw !== 'unconfigured' && notifEmailModeRaw !== 'smtp') {
    invalidFields.push('NOTIFICATION_EMAIL_PROVIDER_MODE (must be unconfigured or smtp)');
  }
  const NOTIFICATION_EMAIL_PROVIDER_MODE = (
    notifEmailModeRaw === 'smtp' ? 'smtp' : 'unconfigured'
  ) as 'unconfigured' | 'smtp';

  const notifLookupRaw = rawEnv.NOTIFICATION_EMAIL_LOOKUP_SUPPORTED;
  if (notifLookupRaw !== undefined && notifLookupRaw !== 'true' && notifLookupRaw !== 'false') {
    invalidFields.push('NOTIFICATION_EMAIL_LOOKUP_SUPPORTED (must be true or false)');
  }
  const NOTIFICATION_EMAIL_LOOKUP_SUPPORTED = notifLookupRaw === 'true';

  const parsePositiveIntField = (
    envName: string,
    defaultVal: number,
    min: number,
    max: number
  ): number => {
    const raw = rawEnv[envName];
    if (raw === undefined || raw === '') return defaultVal;
    if (!/^\d+$/.test(raw)) {
      invalidFields.push(`${envName} (must be an integer between ${min} and ${max})`);
      return defaultVal;
    }
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      invalidFields.push(`${envName} (must be an integer between ${min} and ${max})`);
      return defaultVal;
    }
    return n;
  };

  const parsePositiveIntListField = (
    envName: string,
    defaultVal: number[],
    max: number
  ): number[] => {
    const raw = rawEnv[envName];
    if (raw === undefined || raw === '') return defaultVal;
    const items = raw.split(',').map((item) => item.trim());
    const values = items.map(Number);
    if (!items.every((item) => /^\d+$/.test(item)) || values.some((n) => n < 1 || n > max)) {
      invalidFields.push(`${envName} (must be comma-separated integers between 1 and ${max})`);
      return defaultVal;
    }
    return values;
  };

  const pollInt = (key: keyof TrackingPollConfig, max: number) =>
    parsePositiveIntField(key, DEFAULT_TRACKING_POLL[key], 1, max);
  const trackingPoll: TrackingPollConfig = {
    TRACKING_POLL_BATCH_SIZE: pollInt('TRACKING_POLL_BATCH_SIZE', 1000),
    TRACKING_POLL_MAX_BATCHES: pollInt('TRACKING_POLL_MAX_BATCHES', 100),
    // Leave room for the existing ten-second isolated call timeout and final writes.
    TRACKING_POLL_RUN_BUDGET_MS: pollInt(
      'TRACKING_POLL_RUN_BUDGET_MS',
      TRACKING_POLL_INTERVAL_MS - 15_000
    ),
    TRACKING_POLL_CARRIER_CONCURRENCY: pollInt('TRACKING_POLL_CARRIER_CONCURRENCY', 32),
    TRACKING_POLL_CARRIER_RPS: pollInt('TRACKING_POLL_CARRIER_RPS', 100),
  };

  const NOTIFICATION_EMAIL_BACKOFF_MS = parsePositiveIntListField(
    'NOTIFICATION_EMAIL_BACKOFF_MS',
    [1000, 5000, 30000],
    86400000
  );
  const NOTIFICATION_ESCALATION_HOURS = parsePositiveIntListField(
    'NOTIFICATION_ESCALATION_HOURS',
    [4, 12, 24],
    8760
  );
  const NOTIFICATION_CLAIM_REMINDER_HOURS = parsePositiveIntListField(
    'NOTIFICATION_CLAIM_REMINDER_HOURS',
    [48, 24, 6],
    8760
  );
  const NOTIFICATION_EMAIL_MAX_ATTEMPTS = parsePositiveIntField(
    'NOTIFICATION_EMAIL_MAX_ATTEMPTS',
    3,
    1,
    10
  );
  const NOTIFICATION_LIST_DEFAULT_LIMIT = parsePositiveIntField(
    'NOTIFICATION_LIST_DEFAULT_LIMIT',
    20,
    1,
    100
  );
  const NOTIFICATION_LIST_MAX_LIMIT = parsePositiveIntField(
    'NOTIFICATION_LIST_MAX_LIMIT',
    100,
    1,
    200
  );
  const CARRIER_WEBHOOK_RETENTION_DAYS = parsePositiveIntField(
    'CARRIER_WEBHOOK_RETENTION_DAYS',
    30,
    1,
    3650
  );
  const NOTIFICATION_RETENTION_DAYS = parsePositiveIntField(
    'NOTIFICATION_RETENTION_DAYS',
    90,
    1,
    3650
  );
  const NOTIFICATION_DIGEST_HOUR_LOCAL = parsePositiveIntField(
    'NOTIFICATION_DIGEST_HOUR_LOCAL',
    8,
    0,
    23
  );
  let EXPORT_MAX_ROWS = 10000;
  if (rawEnv.EXPORT_MAX_ROWS !== undefined && rawEnv.EXPORT_MAX_ROWS !== '') {
    const parsed = Number(rawEnv.EXPORT_MAX_ROWS);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000000) {
      invalidFields.push('EXPORT_MAX_ROWS (must be an integer between 1 and 1000000)');
    } else {
      EXPORT_MAX_ROWS = parsed;
    }
  }

  let EXPORT_JOB_TTL_SECONDS = 86400;
  if (rawEnv.EXPORT_JOB_TTL_SECONDS !== undefined && rawEnv.EXPORT_JOB_TTL_SECONDS !== '') {
    const parsed = Number(rawEnv.EXPORT_JOB_TTL_SECONDS);
    if (!Number.isSafeInteger(parsed) || parsed < 300 || parsed > 2592000) {
      invalidFields.push('EXPORT_JOB_TTL_SECONDS (must be an integer between 300 and 2592000)');
    } else {
      EXPORT_JOB_TTL_SECONDS = parsed;
    }
  }

  const EXPORT_RULE_VERSION = (rawEnv.EXPORT_RULE_VERSION || 'RULES_V1_2026').trim();

  const delivery = deliverySettings(rawEnv, invalidFields, service);
  if (invalidFields.length > 0) {
    throw new ConfigValidationError(invalidFields);
  }

  return {
    NODE_ENV,
    PORT,
    LISTEN_HOST,
    METRICS_PORT: metricsPort || undefined,
    WORKER_HEALTH_PORT,
    DATABASE_URL,
    REDIS_HOST,
    REDIS_PORT,
    REDIS_PASSWORD,
    S3_ENDPOINT,
    S3_REGION,
    S3_ACCESS_KEY,
    S3_SECRET_KEY,
    S3_BUCKET,
    S3_FORCE_PATH_STYLE,
    CARRIER_MODE,
    ...ghnPartnerSettings(rawEnv),
    GHN_API_BASE_URL: GHN_API_BASE_URL ?? undefined,
    VTP_API_BASE_URL: VTP_API_BASE_URL ?? undefined,
    JT_API_BASE_URL: JT_API_BASE_URL ?? undefined,
    JT_API_ACCOUNT: rawEnv.JT_API_ACCOUNT,
    JT_PRIVATE_KEY: rawEnv.JT_PRIVATE_KEY,
    GHTK_API_BASE_URL: GHTK_API_BASE_URL ?? undefined,
    GHTK_CLIENT_SOURCE,
    LOG_LEVEL,
    AUTH_TOKEN_SECRET,
    AUTH_TOKEN_TTL_SECONDS,
    AUTH_LOGIN_OTP_ENABLED,
    PASSWORD_RESET_TTL_SECONDS,
    AUDIT_IDENTIFIER_HMAC_KEY: AUDIT_IDENTIFIER_HMAC_KEY!,
    TRUST_PROXY_HOPS,
    TRUSTED_PROXY_CIDRS,
    FRONTEND_URL,
    MFA_ENCRYPTION_KEY,
    RBAC_SEED_RETRY_INTERVAL_MS,
    RBAC_SEED_MAX_ATTEMPTS,
    RBAC_SEED_BACKOFF_FACTOR,
    MAX_IMPORT_FILE_SIZE_BYTES,
    ALLOWED_IMPORT_MIME_TYPES,
    MALWARE_SCANNER_ENABLED,
    ...attachmentConfig,
    ...draftConfig,
    ...billingConfig,
    ...delivery,
    ...trackingPoll,
    SERVER_LIMITS,
    BULK_ACTION_MAX_ITEMS,
    NOTIFICATION_EMAIL_PROVIDER_MODE,
    NOTIFICATION_EMAIL_LOOKUP_SUPPORTED,
    NOTIFICATION_EMAIL_MAX_ATTEMPTS,
    NOTIFICATION_EMAIL_BACKOFF_MS,
    NOTIFICATION_LIST_DEFAULT_LIMIT,
    NOTIFICATION_LIST_MAX_LIMIT,
    CARRIER_WEBHOOK_RETENTION_DAYS,
    NOTIFICATION_RETENTION_DAYS,
    NOTIFICATION_DIGEST_HOUR_LOCAL,
    NOTIFICATION_ESCALATION_HOURS,
    NOTIFICATION_CLAIM_REMINDER_HOURS,
    EXPORT_MAX_ROWS,
    EXPORT_JOB_TTL_SECONDS,
    EXPORT_RULE_VERSION,
  };
}

/**
 * Resolves the configured maximum items per bulk action batch (FEAT-COM-03).
 * Fails closed on invalid configuration.
 */
export function resolveBulkActionMaxItems(override?: number): number {
  if (override !== undefined) {
    if (!Number.isSafeInteger(override) || override < 1 || override > 1000) {
      throw new ConfigValidationError([
        'BULK_ACTION_MAX_ITEMS (override must be between 1 and 1000)',
      ]);
    }
    return override;
  }
  const raw = process.env.BULK_ACTION_MAX_ITEMS;
  if (raw !== undefined && raw !== '') {
    if (!/^\d+$/.test(raw)) {
      throw new ConfigValidationError([
        'BULK_ACTION_MAX_ITEMS (must be an integer between 1 and 1000)',
      ]);
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000) {
      throw new ConfigValidationError(['BULK_ACTION_MAX_ITEMS (must be between 1 and 1000)']);
    }
    return parsed;
  }
  return 100;
}

// --- Correlation Identification ---
export const CORRELATION_ID_HEADER = 'x-correlation-id' as const;

/**
 * Validates whether an incoming correlation identifier adheres to format and safety constraints.
 * Safe format: 8 to 128 characters, alphanumeric, hyphen, underscore.
 */
export function isValidCorrelationId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (id.length < 8 || id.length > 128) return false;
  return /^[a-zA-Z0-9_-]+$/.test(id);
}

/**
 * Normalizes an incoming correlation ID, or generates a new secure UUID v4 if absent or invalid.
 */
export function normalizeCorrelationId(candidate?: string | null): string {
  if (candidate && isValidCorrelationId(candidate.trim())) {
    return candidate.trim();
  }
  return randomUUID();
}

// --- Structured Logging & Secret Redaction ---
const SENSITIVE_PATTERNS = [
  /password/i,
  /^SMTP_(?:PASS|USER|FROM)$/i,
  /^recipient$/i,
  /^(?:digest|bizContent|(?:jt_)?api_?account)$/i,
  /secret/i,
  /token/i,
  /auth/i,
  /credential/i,
  /key/i,
  /bearer/i,
  /cookie/i,
  /connection.*string/i,
  /identifier/i,
  /email/i,
  /phone/i,
];

import { getCurrentTraceAndSpanId } from './telemetry.js';

const REDACTED_MARKER = '[REDACTED]';

/**
 * Recursively redacts sensitive keys and values from objects, arrays, and error metadata.
 * Completely redacts database connection strings (PostgreSQL, Redis, etc.) and credential URIs (Finding 8).
 */
export function redactSensitiveData(data: unknown): unknown {
  if (data === null || data === undefined) return data;
  if (typeof data === 'string') {
    let sanitized = data;
    // Redact complete connection string URIs (PostgreSQL, Redis, MongoDB, AMQP)
    sanitized = sanitized.replace(
      /(postgresql|postgres|redis|rediss|mongodb|mongodb\+srv|amqp|amqps):\/\/[^\s"',;]+/gi,
      REDACTED_MARKER
    );
    // Redact any other URI containing credentials (user:pass@host)
    if (sanitized.includes('://') && sanitized.includes('@')) {
      sanitized = sanitized.replace(
        /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"',;]*@[^\s"',;]+/g,
        REDACTED_MARKER
      );
    }
    // Redact Bearer tokens
    sanitized = sanitized.replace(/(bearer\s+)([^\s,;]+)/gi, `$1${REDACTED_MARKER}`);
    // Redact the whole value of a quoted JSON field whose name contains a secret word
    // ("password": " x y", "access_token": "…", "X-API-Key": "…"), quotes kept.
    sanitized = sanitized.replace(
      /("[^"]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|api[_-]?account|digest|credential)[^"]*"\s*:\s*")((?:[^"\\]|\\.)*)(")/gi,
      `$1${REDACTED_MARKER}$3`
    );
    // Redact inline secrets, passwords, and tokens
    sanitized = sanitized.replace(
      /(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|api[_-]?account|digest|credential)([:=\s]+)([^\s,;]+)/gi,
      `$1$2${REDACTED_MARKER}`
    );
    return sanitized;
  }
  if (typeof data !== 'object') return data;

  if (Array.isArray(data)) {
    return data.map((item) => redactSensitiveData(item));
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    const isSensitiveKey = SENSITIVE_PATTERNS.some((pattern) => pattern.test(key));
    if (isSensitiveKey) {
      result[key] = REDACTED_MARKER;
    } else if (typeof value === 'object' && value !== null) {
      result[key] = redactSensitiveData(value);
    } else if (typeof value === 'string') {
      result[key] = redactSensitiveData(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Safely sanitizes an error message or object by stripping passwords, tokens, and credentials (P1 Finding 2)
 */
export function sanitizeErrorMessage(err: unknown): string {
  if (!err) return 'Unknown error';
  const rawMsg = err instanceof Error ? err.message : String(err);
  return redactSensitiveData(rawMsg) as string;
}

export interface StructuredLogEntry {
  level: LogLevel;
  service: string;
  message: string;
  correlationId?: string;
  traceId?: string;
  spanId?: string;
  timestamp?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Formats a log entry into a single line of sanitized, machine-parseable JSON.
 * Redacts both metadata AND message text to prevent accidental credential leakage (Finding 2).
 * Integrates distributed tracing correlation with traceId and spanId (Finding 10).
 */
export function formatStructuredLog(entry: StructuredLogEntry): string {
  const sanitizedMetadata = entry.metadata
    ? (redactSensitiveData(entry.metadata) as Record<string, unknown>)
    : undefined;

  const sanitizedMessage =
    typeof entry.message === 'string'
      ? (redactSensitiveData(entry.message) as string)
      : entry.message;

  const activeIds = getCurrentTraceAndSpanId();
  const traceId = entry.traceId || activeIds.traceId;
  const spanId = entry.spanId || activeIds.spanId;

  const logObject = {
    level: entry.level,
    time: entry.timestamp || new Date().toISOString(),
    service: entry.service,
    correlationId: entry.correlationId,
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    message: sanitizedMessage,
    ...(sanitizedMetadata && Object.keys(sanitizedMetadata).length > 0
      ? { metadata: sanitizedMetadata }
      : {}),
  };

  return JSON.stringify(logObject);
}

export * from './telemetry.js';

export function resolveMfaEncryptionKey(
  configuredKey?: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const key = configuredKey?.trim();
  if (key && key.length >= 32 && key !== DEV_MFA_KEY) return key;
  if (allowsDevDefaults(env)) return DEV_MFA_KEY;
  throw new ConfigValidationError([
    'MFA_ENCRYPTION_KEY (requires a configured key of at least 32 characters)',
  ]);
}

export {
  resolveExportMaxRows,
  resolveExportJobTtlSeconds,
  resolveExportRuleVersion,
} from './exports.js';
