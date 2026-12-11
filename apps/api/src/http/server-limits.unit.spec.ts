import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import {
  ConfigValidationError,
  serverLimitDefaults,
  serverLimits,
  validateConfig,
  withPostgresSessionTimeouts,
} from '@shipde/config';
import { defaultPrismaOptions } from '../prisma/prisma.service';
import {
  DEFAULT_OUTBOUND_TIMEOUT_MS,
  MAX_OUTBOUND_TIMEOUT_MS,
  deadlineSignal,
  timedFetch,
} from './outbound-timeout';
import { applyServerTimeouts } from './server-timeouts';

const DB = 'postgresql://user:secret@db.internal:5432/shipde?schema=public';
const ENV = { NODE_ENV: 'test', DATABASE_URL: DB, S3_ACCESS_KEY: 'unit', S3_SECRET_KEY: 'unit' };

describe('server limit config (TASK-FOUND-03 hardening)', () => {
  it('uses the documented defaults when nothing is set', () => {
    const errors: string[] = [];
    assert.deepEqual(serverLimits({}, errors), {
      HTTP_REQUEST_TIMEOUT_MS: 90_000,
      HTTP_HEADERS_TIMEOUT_MS: 20_000,
      HTTP_KEEP_ALIVE_TIMEOUT_MS: 65_000,
      API_JSON_BODY_LIMIT_BYTES: 102_400,
      DB_STATEMENT_TIMEOUT_MS: 30_000,
      DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 60_000,
    });
    assert.deepEqual(errors, []);
  });

  it('reads valid values, including 0 for the database caps', () => {
    const errors: string[] = [];
    const limits = serverLimits(
      {
        HTTP_REQUEST_TIMEOUT_MS: '60000',
        HTTP_HEADERS_TIMEOUT_MS: '15000',
        HTTP_KEEP_ALIVE_TIMEOUT_MS: '75000',
        API_JSON_BODY_LIMIT_BYTES: '262144',
        DB_STATEMENT_TIMEOUT_MS: '0',
        DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: '0',
      },
      errors
    );
    assert.deepEqual(errors, []);
    assert.equal(limits.HTTP_REQUEST_TIMEOUT_MS, 60_000);
    assert.equal(limits.HTTP_HEADERS_TIMEOUT_MS, 15_000);
    assert.equal(limits.HTTP_KEEP_ALIVE_TIMEOUT_MS, 75_000);
    assert.equal(limits.API_JSON_BODY_LIMIT_BYTES, 262_144);
    assert.equal(limits.DB_STATEMENT_TIMEOUT_MS, 0);
    assert.equal(limits.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS, 0);
  });

  for (const [key, value] of [
    ['HTTP_REQUEST_TIMEOUT_MS', '999'],
    ['HTTP_REQUEST_TIMEOUT_MS', '300001'],
    ['HTTP_HEADERS_TIMEOUT_MS', '0'],
    ['HTTP_KEEP_ALIVE_TIMEOUT_MS', '65s'],
    ['API_JSON_BODY_LIMIT_BYTES', '100'],
    ['API_JSON_BODY_LIMIT_BYTES', '-1'],
    ['DB_STATEMENT_TIMEOUT_MS', ' 30000'],
    ['DB_IDLE_IN_TRANSACTION_TIMEOUT_MS', '1.5'],
  ] as const) {
    it(`rejects ${key}=${JSON.stringify(value)} and keeps the default`, () => {
      const errors: string[] = [];
      const limits = serverLimits({ [key]: value }, errors);
      assert.equal(errors.length, 1);
      assert.match(errors[0], new RegExp(`^${key} `));
      assert.equal(limits[key], serverLimitDefaults[key]);
    });
  }

  it('rejects a headers timeout longer than the request timeout', () => {
    const errors: string[] = [];
    serverLimits({ HTTP_REQUEST_TIMEOUT_MS: '10000', HTTP_HEADERS_TIMEOUT_MS: '20000' }, errors);
    assert.deepEqual(errors, ['HTTP_HEADERS_TIMEOUT_MS (must not exceed HTTP_REQUEST_TIMEOUT_MS)']);
  });

  it('fails startup validation on an invalid value', () => {
    assert.throws(
      () => validateConfig({ ...ENV, API_JSON_BODY_LIMIT_BYTES: 'big' }),
      (err: unknown) =>
        err instanceof ConfigValidationError && /API_JSON_BODY_LIMIT_BYTES/.test(String(err))
    );
    assert.equal(validateConfig(ENV).SERVER_LIMITS?.HTTP_REQUEST_TIMEOUT_MS, 90_000);
  });
});

describe('PostgreSQL session timeouts', () => {
  const both = { statementTimeoutMs: 30_000, idleInTransactionTimeoutMs: 60_000 };
  const options = (url: string) => new URL(url).searchParams.get('options');

  it('adds both settings through the libpq options parameter', () => {
    const url = withPostgresSessionTimeouts(DB, both);
    assert.equal(
      options(url),
      '-c statement_timeout=30000 -c idle_in_transaction_session_timeout=60000'
    );
    assert.equal(new URL(url).searchParams.get('schema'), 'public');
    assert.ok(url.startsWith(DB + '&options='));
  });

  it('starts a query string when the URL has none', () => {
    const url = withPostgresSessionTimeouts('postgresql://u:p@h:5432/db', both);
    assert.ok(url.startsWith('postgresql://u:p@h:5432/db?options='));
  });

  it('skips a 0 setting and returns the URL unchanged when both are 0', () => {
    const one = withPostgresSessionTimeouts(DB, { ...both, idleInTransactionTimeoutMs: 0 });
    assert.equal(options(one), '-c statement_timeout=30000');
    assert.equal(
      withPostgresSessionTimeouts(DB, { statementTimeoutMs: 0, idleInTransactionTimeoutMs: 0 }),
      DB
    );
  });

  it('leaves an operator-supplied options parameter alone', () => {
    const own = `${DB}&options=-c%20statement_timeout%3D5000`;
    assert.equal(withPostgresSessionTimeouts(own, both), own);
  });

  it('is what the API Prisma client connects with by default', () => {
    const opts = defaultPrismaOptions({ DATABASE_URL: DB, DB_STATEMENT_TIMEOUT_MS: '15000' }) as {
      datasources: { db: { url: string } };
    };
    assert.equal(
      options(opts.datasources.db.url),
      '-c statement_timeout=15000 -c idle_in_transaction_session_timeout=60000'
    );
    assert.equal(defaultPrismaOptions({}), undefined);
    assert.equal(
      defaultPrismaOptions({ DATABASE_URL: `${DB}&options=-c%20statement_timeout%3D5000` }),
      undefined
    );
    assert.equal(
      defaultPrismaOptions({
        DATABASE_URL: DB,
        DB_STATEMENT_TIMEOUT_MS: '0',
        DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: '0',
      }),
      undefined
    );
  });
});

describe('HTTP server timeouts', () => {
  it('sets request, headers and keep-alive timeouts on the Node server', () => {
    const server = createServer();
    applyServerTimeouts(server, serverLimitDefaults);
    assert.equal(server.requestTimeout, 90_000);
    assert.equal(server.headersTimeout, 20_000);
    assert.equal(server.keepAliveTimeout, 65_000);
  });
});

describe('outbound HTTP deadline helper', () => {
  it('aborts a call that never answers', async () => {
    let seen: AbortSignal | undefined;
    const hang = (_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        seen = init?.signal ?? undefined;
        seen?.addEventListener('abort', () => reject(seen?.reason));
      });
    const started = Date.now();
    await assert.rejects(timedFetch(50, hang)('https://carrier.example.test/v2/x'), {
      name: 'TimeoutError',
    });
    assert.ok(Date.now() - started < 2_000);
    assert.equal(seen?.aborted, true);
  });

  it('still honours an earlier caller signal', async () => {
    const caller = new AbortController();
    const signal = deadlineSignal(DEFAULT_OUTBOUND_TIMEOUT_MS, caller.signal);
    assert.equal(signal.aborted, false);
    caller.abort(new Error('caller gave up'));
    assert.equal(signal.aborted, true);
    assert.equal((signal.reason as Error).message, 'caller gave up');
  });

  it('passes the response and request options through', async () => {
    const fetcher = timedFetch(1_000, async (url, init) => {
      assert.equal(String(url), 'https://carrier.example.test/ok');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.ok(init?.signal instanceof AbortSignal);
      return new Response('ok', { status: 200 });
    });
    const res = await fetcher('https://carrier.example.test/ok', {
      method: 'POST',
      redirect: 'error',
    });
    assert.equal(await res.text(), 'ok');
  });

  it('rejects a missing or negative budget and caps long ones', () => {
    assert.throws(() => deadlineSignal(0), RangeError);
    assert.throws(() => timedFetch(-1), RangeError);
    assert.throws(() => deadlineSignal(Number.NaN), RangeError);
    assert.equal(MAX_OUTBOUND_TIMEOUT_MS, 60_000);
    assert.equal(deadlineSignal(10 * 60_000).aborted, false);
  });
});
