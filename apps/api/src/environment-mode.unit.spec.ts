import { strict as assert } from 'node:assert';
import { describe, test } from 'node:test';
import {
  ConfigValidationError,
  isProductionEnvironment,
  resolveEnvironmentMode,
  validateConfig,
} from '@shipde/config';
import { resolveAccessTokenSecret } from './auth/token.util';
import { resolveFrontendBaseUrl } from './invitations/invitation-url.util';

/**
 * Risk 3 (P1) of the 09/12 architecture review: an unset NODE_ENV used to mean development,
 * which skipped every production check. These tests pin the fail-closed behaviour.
 */

const BASE = {
  DATABASE_URL: 'postgresql://postgres:unit@localhost:5432/unit',
  S3_ACCESS_KEY: 'unit-access',
  S3_SECRET_KEY: 'unit-secret',
};

const PRODUCTION_SECRETS = {
  DATABASE_URL: 'postgresql://postgres:prod@db.internal:5432/shipde',
  REDIS_HOST: 'redis.internal',
  REDIS_PORT: '6379',
  S3_ENDPOINT: 'https://s3.internal',
  S3_REGION: 'ap-southeast-1',
  S3_ACCESS_KEY: 'prod-access-key',
  S3_SECRET_KEY: 'prod-secret-key',
  S3_BUCKET: 'shipde-prod',
  CARRIER_MODE: 'disabled',
  AUTH_TOKEN_SECRET: 'a'.repeat(48),
  MFA_ENCRYPTION_KEY: 'b'.repeat(64),
  AUDIT_IDENTIFIER_HMAC_KEY: 'c'.repeat(40),
};

function invalidFieldsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    validateConfig(env);
  } catch (err) {
    assert.ok(err instanceof ConfigValidationError);
    return err.invalidFields;
  }
  return [];
}

describe('Risk 3: environment mode resolves fail-closed', () => {
  test('an unset or blank NODE_ENV without SHIPDE_ENV is production', () => {
    assert.equal(resolveEnvironmentMode({}), 'production');
    assert.equal(resolveEnvironmentMode({ NODE_ENV: '' }), 'production');
    assert.equal(resolveEnvironmentMode({ NODE_ENV: '   ' }), 'production');
    assert.equal(isProductionEnvironment({}), true);
  });

  test('SHIPDE_ENV names development or test only when NODE_ENV is unset', () => {
    assert.equal(resolveEnvironmentMode({ SHIPDE_ENV: 'development' }), 'development');
    assert.equal(resolveEnvironmentMode({ SHIPDE_ENV: 'test' }), 'test');
    assert.equal(resolveEnvironmentMode({ NODE_ENV: 'test', SHIPDE_ENV: 'production' }), 'test');
    assert.equal(
      resolveEnvironmentMode({ NODE_ENV: 'production', SHIPDE_ENV: 'development' }),
      'production'
    );
  });

  test('unknown values resolve to production', () => {
    assert.equal(resolveEnvironmentMode({ NODE_ENV: 'staging' }), 'production');
    assert.equal(resolveEnvironmentMode({ SHIPDE_ENV: 'dev' }), 'production');
  });
});

describe('Risk 3: validateConfig without NODE_ENV runs the production checks', () => {
  test('missing secrets and production dependencies are rejected', () => {
    const fields = invalidFieldsOf({ ...BASE });
    for (const name of [
      'REDIS_HOST',
      'S3_ENDPOINT',
      'S3_BUCKET',
      'AUTH_TOKEN_SECRET',
      'MFA_ENCRYPTION_KEY',
      'AUDIT_IDENTIFIER_HMAC_KEY',
    ]) {
      assert.ok(
        fields.some((field) => field.startsWith(name)),
        `${name} should be required when NODE_ENV is unset; got ${fields.join(' | ')}`
      );
    }
  });

  test('mock carriers are rejected', () => {
    const fields = invalidFieldsOf({ ...PRODUCTION_SECRETS, CARRIER_MODE: 'mock' });
    assert.ok(fields.some((field) => field.startsWith('CARRIER_MODE')));
  });

  test('a complete production environment starts as production and never uses the dev audit key', () => {
    const config = validateConfig({ ...PRODUCTION_SECRETS });
    assert.equal(config.NODE_ENV, 'production');
    assert.equal(config.AUDIT_IDENTIFIER_HMAC_KEY, PRODUCTION_SECRETS.AUDIT_IDENTIFIER_HMAC_KEY);
  });

  test('explicit development or test keeps the local defaults', () => {
    const viaShipde = validateConfig({ ...BASE, SHIPDE_ENV: 'development' });
    assert.equal(viaShipde.NODE_ENV, 'development');
    assert.equal(viaShipde.AUTH_TOKEN_SECRET, undefined);
    const viaNode = validateConfig({ ...BASE, NODE_ENV: 'test' });
    assert.equal(viaNode.NODE_ENV, 'test');
  });

  test('an invalid SHIPDE_ENV or NODE_ENV is reported', () => {
    assert.ok(
      invalidFieldsOf({ ...BASE, SHIPDE_ENV: 'dev' }).some((f) => f.startsWith('SHIPDE_ENV'))
    );
    assert.ok(
      invalidFieldsOf({ ...BASE, NODE_ENV: 'staging' }).some((f) => f.startsWith('NODE_ENV'))
    );
  });
});

describe('Risk 3: runtime fallbacks need an explicit development or test mode', () => {
  test('the access-token secret is never ephemeral when the mode is unset', () => {
    assert.throws(() => resolveAccessTokenSecret(undefined, {}), /AUTH_TOKEN_SECRET is required/);
    assert.equal(resolveAccessTokenSecret(' configured-secret ', {}), 'configured-secret');
    const devSecret = resolveAccessTokenSecret(undefined, { SHIPDE_ENV: 'development' });
    assert.match(devSecret, /^[0-9a-f]{64}$/);
    assert.equal(resolveAccessTokenSecret(undefined, { NODE_ENV: 'test' }), devSecret);
  });

  test('invitation links refuse localhost origins when the mode is unset', () => {
    const saved = {
      NODE_ENV: process.env.NODE_ENV,
      SHIPDE_ENV: process.env.SHIPDE_ENV,
      FRONTEND_URL: process.env.FRONTEND_URL,
    };
    try {
      delete process.env.NODE_ENV;
      delete process.env.SHIPDE_ENV;
      process.env.FRONTEND_URL = 'https://portal.shipde.vn';
      assert.equal(resolveFrontendBaseUrl('http://localhost:3000'), 'https://portal.shipde.vn');
      process.env.SHIPDE_ENV = 'development';
      assert.equal(resolveFrontendBaseUrl('http://localhost:3000'), 'http://localhost:3000');
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
