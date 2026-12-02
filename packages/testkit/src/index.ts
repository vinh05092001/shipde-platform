/**
 * @shipde/testkit
 * Shared test fixtures, assertion helpers, and workspace boundary validation.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

export interface TestFixtureMeta {
  name: string;
  category: string;
  createdAt: Date;
}

export function createMockId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Resolves a monorepo package entrypoint or manifest using standard Node module resolution.
 * Throws an error if the package cannot be resolved.
 */
export function resolveMonorepoPackage(pkgName: string, fromUrl?: string): string {
  const req = createRequire(fromUrl || import.meta.url);
  try {
    return req.resolve(pkgName);
  } catch (err: unknown) {
    throw new Error(`Failed to resolve package "${pkgName}": ${(err as Error).message}`);
  }
}

/**
 * Asserts that a package name resolves to a valid, existing entry point on disk
 * through real Node package export/entry resolution rather than prefix matching.
 */
export function assertValidMonorepoPackage(pkgName: string, fromUrl?: string): boolean {
  try {
    const resolvedPath = resolveMonorepoPackage(pkgName, fromUrl);
    return typeof resolvedPath === 'string' && resolvedPath.length > 0 && existsSync(resolvedPath);
  } catch {
    return false;
  }
}

import type { LivenessResponse, ReadinessResponse } from '@shipde/contracts';
import { WORKSPACE_ENV, type AppConfig } from '@shipde/config';
import { describeDatabaseTarget } from './database.js';

/**
 * Asserts that the given response conforms strictly to the LivenessResponse contract.
 * Fails if missing required fields, if status is not 'ok', or if any sensitive fields leak.
 */
export function assertValidLivenessResponse(data: unknown): asserts data is LivenessResponse {
  if (!data || typeof data !== 'object') {
    throw new Error('Liveness response must be a non-null object');
  }
  const obj = data as Record<string, unknown>;
  if (obj.status !== 'ok') {
    throw new Error(`Expected liveness status 'ok', received '${String(obj.status)}'`);
  }
  if (typeof obj.service !== 'string' || obj.service.trim().length === 0) {
    throw new Error('Liveness response missing or invalid service name');
  }
  if (typeof obj.timestamp !== 'string' || Number.isNaN(Date.parse(obj.timestamp))) {
    throw new Error('Liveness response missing or invalid ISO-8601 timestamp');
  }
  if (typeof obj.correlationId !== 'string' || obj.correlationId.trim().length === 0) {
    throw new Error('Liveness response missing or invalid correlationId');
  }

  assertNoSensitiveData(data);
}

/**
 * Asserts that the given response conforms strictly to the ReadinessResponse contract.
 * Fails if missing required fields or if any sensitive fields leak.
 */
export function assertValidReadinessResponse(
  data: unknown,
  expectedStatus?: 'ok' | 'degraded' | 'error'
): asserts data is ReadinessResponse {
  if (!data || typeof data !== 'object') {
    throw new Error('Readiness response must be a non-null object');
  }
  const obj = data as Record<string, unknown>;
  if (!['ok', 'degraded', 'error'].includes(String(obj.status))) {
    throw new Error(`Invalid readiness status '${String(obj.status)}'`);
  }
  if (expectedStatus && obj.status !== expectedStatus) {
    throw new Error(`Expected readiness status '${expectedStatus}', got '${String(obj.status)}'`);
  }
  if (typeof obj.service !== 'string' || obj.service.trim().length === 0) {
    throw new Error('Readiness response missing or invalid service name');
  }
  if (typeof obj.timestamp !== 'string' || Number.isNaN(Date.parse(obj.timestamp))) {
    throw new Error('Readiness response missing or invalid ISO-8601 timestamp');
  }
  if (typeof obj.correlationId !== 'string' || obj.correlationId.trim().length === 0) {
    throw new Error('Readiness response missing or invalid correlationId');
  }
  if (!obj.checks || typeof obj.checks !== 'object') {
    throw new Error('Readiness response missing checks map');
  }

  assertNoSensitiveData(data);
}

/**
 * Sensitive key patterns and substring patterns that must never appear in responses or sanitized logs.
 */
const SENSITIVE_PATTERNS = [
  /password/i,
  /secret/i,
  /token/i,
  /authorization/i,
  /apikey/i,
  /connection.*string/i,
  /postgres:\/\//i,
  /redis:\/\//i,
  /minioadmin/i,
];

/**
 * Recursively asserts that an object contains no sensitive information in keys or values.
 */
export function assertNoSensitiveData(data: unknown, path = ''): void {
  if (data === null || data === undefined) {
    return;
  }
  if (typeof data === 'string') {
    for (const pattern of SENSITIVE_PATTERNS) {
      if (pattern.test(data)) {
        throw new Error(`Sensitive data leaked at "${path}": matches pattern ${pattern}`);
      }
    }
    return;
  }
  if (typeof data === 'object') {
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      const currentPath = path ? `${path}.${key}` : key;
      for (const pattern of SENSITIVE_PATTERNS) {
        if (pattern.test(key)) {
          throw new Error(`Sensitive key leaked at "${currentPath}": matches pattern ${pattern}`);
        }
      }
      assertNoSensitiveData(value, currentPath);
    }
  }
}

/**
 * Asserts that none of the provided secret values appear as substrings within text.
 */
export function assertNoSecretValues(text: string, secretValues: string[]): void {
  for (const secret of secretValues) {
    if (secret && text.includes(secret)) {
      throw new Error(`Secret value was leaked in text: ${secret}`);
    }
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Reads a test service endpoint from the environment (TASK-AI-262), falling back to the shared
 * local default. Only loopback hosts are accepted, so live test suites can never be pointed at a
 * remote or shared database, Redis or object store by an exported variable.
 */
function loopbackEnv(
  name: 'DATABASE_URL' | 'REDIS_HOST' | 'S3_ENDPOINT',
  fallback: string
): string {
  const value = process.env[name];
  if (!value) return fallback;
  let host = value;
  try {
    host = name === 'REDIS_HOST' ? value : new URL(value).hostname;
  } catch {
    host = '';
  }
  if (!LOOPBACK.has(host.toLowerCase())) {
    const target = name === 'DATABASE_URL' ? describeDatabaseTarget(value) : 'a non-loopback host';
    throw new Error(`${name} for tests must point at a loopback service, got ${target}`);
  }
  return value;
}

/**
 * Generates a valid test configuration object with safe local defaults.
 */
export function createValidTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    NODE_ENV: 'test',
    PORT: 3001,
    WORKER_HEALTH_PORT: 3002,
    DATABASE_URL: loopbackEnv(
      'DATABASE_URL',
      'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
    ),
    REDIS_HOST: loopbackEnv('REDIS_HOST', 'localhost'),
    REDIS_PORT: Number(process.env.REDIS_PORT || 6379),
    REDIS_PASSWORD: undefined,
    S3_ENDPOINT: loopbackEnv('S3_ENDPOINT', 'http://localhost:9000'),
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY: 'minioadmin',
    S3_SECRET_KEY: 'minioadmin',
    S3_BUCKET: process.env.S3_BUCKET || 'shipde-local',
    S3_FORCE_PATH_STYLE: true,
    CARRIER_MODE: 'mock',
    LOG_LEVEL: 'info',
    AUTH_TOKEN_TTL_SECONDS: 43200,
    AUTH_LOGIN_OTP_ENABLED: false,
    PASSWORD_RESET_TTL_SECONDS: 3600,
    FRONTEND_URL: 'http://localhost:3000',
    AUDIT_IDENTIFIER_HMAC_KEY: 'test-audit-hmac-key-placeholder-32-chars',
    TRUST_PROXY_HOPS: 0,
    RBAC_SEED_RETRY_INTERVAL_MS: 1000,
    RBAC_SEED_MAX_ATTEMPTS: 10,
    RBAC_SEED_BACKOFF_FACTOR: 1.5,
    MAX_ATTACHMENT_SIZE_BYTES: WORKSPACE_ENV.DEFAULT_MAX_ATTACHMENT_SIZE_BYTES,
    ATTACHMENT_DEFAULT_RETENTION_DAYS: WORKSPACE_ENV.DEFAULT_ATTACHMENT_RETENTION_DAYS,
    BULK_ACTION_MAX_ITEMS: 100,
    ...overrides,
  };
}

// --- Carrier Mocks ---
export * from './carriers/index.js';

// --- Auth & Verification Mocks ---
export * from './auth/index.js';

// --- MSW Canonical State Handlers ---
export * from './msw/index.js';

// --- HTTP Integration Test Harness (Supertest) ---
import request from 'supertest';
export { request };

// --- Notification Center Fixtures (FEAT-COM-09 / D1, D5) ---
export * from './notifications.js';

// --- Optional, in-process PostgreSQL for DB-backed tests ---
export * from './database.js';
