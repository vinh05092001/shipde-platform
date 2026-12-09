import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import {
  ConfigValidationError,
  resolveEnvironmentMode,
  resolveMfaEncryptionKey,
  validateConfig,
} from '@shipde/config';
import { resolveAccessTokenSecret } from './auth/token.util';
import { resolveFrontendBaseUrl } from './invitations/invitation-url.util';

const BASE = {
  DATABASE_URL: 'postgresql://localhost/unit',
  S3_ACCESS_KEY: 'unit-access',
  S3_SECRET_KEY: 'unit-secret',
};

const PRODUCTION = {
  ...BASE,
  REDIS_HOST: 'redis.internal',
  REDIS_PORT: '6379',
  S3_ENDPOINT: 'https://s3.internal',
  S3_REGION: 'ap-southeast-1',
  S3_BUCKET: 'unit-bucket',
  AUTH_TOKEN_SECRET: randomBytes(32).toString('hex'),
  MFA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  AUDIT_IDENTIFIER_HMAC_KEY: randomBytes(32).toString('hex'),
  CARRIER_VAULT_KEY: randomBytes(32).toString('hex'),
};

function rejected(env: NodeJS.ProcessEnv, fields: string[]) {
  assert.throws(
    () => validateConfig(env),
    (error) => {
      assert.ok(error instanceof ConfigValidationError);
      for (const field of fields) {
        assert.ok(
          error.invalidFields.some((entry) => entry.startsWith(field + ' ')),
          field
        );
      }
      for (const secret of Object.values(PRODUCTION).filter((value) => value.length === 64)) {
        assert.ok(!error.message.includes(secret));
      }
      return true;
    }
  );
}

describe('production configuration', () => {
  test('only exact NODE_ENV=development and test select local settings', () => {
    for (const NODE_ENV of [undefined, '', ' ', 'staging', 'TEST', ' development ', 'production']) {
      const env = { NODE_ENV, SHIPDE_ENV: 'test', ALLOW_DEV_DEFAULTS: '1' };
      assert.equal(resolveEnvironmentMode(env), 'production');
      rejected(env, [
        'DATABASE_URL',
        'REDIS_HOST',
        'REDIS_PORT',
        'S3_ENDPOINT',
        'S3_REGION',
        'S3_BUCKET',
        'S3_ACCESS_KEY',
        'S3_SECRET_KEY',
        'AUTH_TOKEN_SECRET',
        'MFA_ENCRYPTION_KEY',
        'AUDIT_IDENTIFIER_HMAC_KEY',
        'CARRIER_VAULT_KEY',
      ]);
      assert.throws(() => resolveAccessTokenSecret(undefined, env), /AUTH_TOKEN_SECRET/);
      assert.throws(() => resolveMfaEncryptionKey(undefined, env), /MFA_ENCRYPTION_KEY/);
    }
    rejected({ ...PRODUCTION, NODE_ENV: 'staging' }, ['NODE_ENV']);
    rejected({ ...PRODUCTION, CARRIER_MODE: 'mock' }, ['CARRIER_MODE']);
    assert.equal(validateConfig(PRODUCTION).NODE_ENV, 'production');
  });

  test('production requires the same 32-byte hex encoding the carrier vault accepts', () => {
    for (const value of [undefined, '', ' ', 'x'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
      rejected({ ...PRODUCTION, CARRIER_VAULT_KEY: value }, ['CARRIER_VAULT_KEY']);
    }
  });

  test('explicit development requires keys until the operator opts into defaults', () => {
    const env = { ...BASE, NODE_ENV: 'development' };
    for (const flag of [undefined, '0', 'true', ' 1']) {
      const raw = { ...env, ALLOW_DEV_DEFAULTS: flag };
      rejected(raw, ['AUTH_TOKEN_SECRET', 'MFA_ENCRYPTION_KEY', 'AUDIT_IDENTIFIER_HMAC_KEY']);
      assert.throws(() => resolveAccessTokenSecret(undefined, raw), /AUTH_TOKEN_SECRET/);
      assert.throws(() => resolveMfaEncryptionKey(undefined, raw), /MFA_ENCRYPTION_KEY/);
    }
    assert.equal(validateConfig({ ...PRODUCTION, ...env }).NODE_ENV, 'development');
    const dev = { ...env, ALLOW_DEV_DEFAULTS: '1' };
    const testEnv = { ...BASE, NODE_ENV: 'test' };
    const localConfig = validateConfig(dev);
    assert.ok(localConfig.AUDIT_IDENTIFIER_HMAC_KEY);
    rejected(
      {
        ...PRODUCTION,
        AUDIT_IDENTIFIER_HMAC_KEY: localConfig.AUDIT_IDENTIFIER_HMAC_KEY,
        MFA_ENCRYPTION_KEY: resolveMfaEncryptionKey(undefined, dev),
      },
      ['AUDIT_IDENTIFIER_HMAC_KEY', 'MFA_ENCRYPTION_KEY']
    );
    assert.equal(validateConfig(testEnv).NODE_ENV, 'test');
    const tokenKey = resolveAccessTokenSecret(undefined, testEnv);
    assert.match(tokenKey, /^[0-9a-f]{64}$/);
    assert.ok(resolveAccessTokenSecret(undefined, dev) === tokenKey);
    assert.ok(
      resolveMfaEncryptionKey(undefined, dev) === resolveMfaEncryptionKey(undefined, testEnv)
    );
    // An earlier permitted call must never make the cached secret available to production.
    assert.throws(() => resolveAccessTokenSecret(undefined, {}), /AUTH_TOKEN_SECRET/);
  });

  test('production binds loopback unless one specific interface is named', () => {
    assert.equal(validateConfig(PRODUCTION).LISTEN_HOST, '127.0.0.1');
    assert.equal(
      validateConfig({ ...PRODUCTION, LISTEN_HOST: '10.0.0.5' }).LISTEN_HOST,
      '10.0.0.5'
    );
    assert.equal(validateConfig({ ...PRODUCTION, LISTEN_HOST: '::1' }).LISTEN_HOST, '::1');
    // Every IPv6 spelling is normalized before the wildcard check and before listen().
    assert.equal(
      validateConfig({ ...PRODUCTION, LISTEN_HOST: 'FD00:0:0:0:0:0:0:0005' }).LISTEN_HOST,
      'fd00::5'
    );
    const wildcards = [
      '0.0.0.0',
      '::',
      '::0',
      '0::0',
      '0:0::0:0',
      '0000:0000::',
      '0:0:0:0:0:0:0:0',
      '0000:0000:0000:0000:0000:0000:0000:0000',
      '::0.0.0.0',
      '::ffff:0.0.0.0',
      '::ffff:0:0',
      '0:0:0:0:0:ffff:0:0',
      '::FFFF:0.0.0.0',
    ];
    const notLiterals = [
      'localhost',
      'api.internal',
      ' 127.0.0.1',
      '127.1',
      'fe80::1%eth0',
      '[::1]',
    ];
    for (const LISTEN_HOST of [...wildcards, ...notLiterals]) {
      rejected({ ...PRODUCTION, LISTEN_HOST }, ['LISTEN_HOST']);
    }
    const testEnv = { ...BASE, NODE_ENV: 'test' };
    assert.equal(validateConfig(testEnv).LISTEN_HOST, undefined);
    assert.equal(validateConfig({ ...testEnv, LISTEN_HOST: '0.0.0.0' }).LISTEN_HOST, '0.0.0.0');
    rejected({ ...testEnv, LISTEN_HOST: 'localhost' }, ['LISTEN_HOST']);
  });

  test('invitation links exclude local origins when the mode is unset', () => {
    const saved = { NODE_ENV: process.env.NODE_ENV, FRONTEND_URL: process.env.FRONTEND_URL };
    try {
      delete process.env.NODE_ENV;
      process.env.FRONTEND_URL = 'https://portal.example.invalid';
      assert.equal(resolveFrontendBaseUrl('http://localhost:3000'), process.env.FRONTEND_URL);
      process.env.NODE_ENV = 'development';
      assert.equal(resolveFrontendBaseUrl('http://localhost:3000'), 'http://localhost:3000');
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

for (const service of ['api', 'worker']) {
  test(`${service} startup skips local files in production and loads them in development`, () => {
    const root = mkdtempSync(join(tmpdir(), 'shipde-env-'));
    const cwd = join(root, 'apps', service);
    try {
      mkdirSync(cwd, { recursive: true });
      copyFileSync(
        resolve(__dirname, '../../', service, 'tsconfig.json'),
        join(cwd, 'tsconfig.json')
      );
      // Keep startup offline in both modes. PORT reveals whether the file was read.
      writeFileSync(
        join(root, '.env'),
        'NODE_ENV=development\nALLOW_DEV_DEFAULTS=1\nPORT=from-file\n'
      );
      for (const mode of [undefined, 'production', 'development']) {
        const env = { ...process.env };
        delete env.NODE_ENV;
        delete env.PORT;
        if (mode) env.NODE_ENV = mode;
        env.WORKER_HEALTH_PORT = 'invalid';
        env.CARRIER_VAULT_KEY = '';
        const entry = resolve(__dirname, '..', '..', service, 'src', 'main.ts');
        const child = spawnSync('bun', ['--no-env-file', entry], {
          cwd,
          env,
          encoding: 'utf8',
          timeout: 60_000,
        });
        assert.ifError(child.error);
        assert.equal(child.status, 1);
        assert.match(child.stderr, /WORKER_HEALTH_PORT/);
        if (mode === 'development') {
          assert.match(child.stderr, /\bPORT \(/);
        } else {
          assert.match(child.stderr, /CARRIER_VAULT_KEY/);
          assert.doesNotMatch(child.stderr, /\bPORT \(/);
        }
        assert.doesNotMatch(child.stderr, /from-file/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
