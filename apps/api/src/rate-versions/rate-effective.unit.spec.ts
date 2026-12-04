import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { effectiveQuery, parseDate, vietnamDateOf } from './rate-effective-input';
import { RateEffectiveService, coverageOf } from './rate-effective.service';
import { RateVersionsController } from './rate-versions.controller';
import type { RateActor } from './rate-versions.service';

const ACCOUNT = '6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f';
const base = { carrier_account_id: ACCOUNT, service_code: 'STANDARD' };

function rejection(run: () => unknown): { status: number; field?: string; code?: string } {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return { status: err.getStatus(), field: err.fields?.[0]?.field, code: err.fields?.[0]?.code };
  }
  assert.fail('expected a rejection');
}

test('AC-RATE-04-02 the date basis: a calendar date as given, an instant on its Vietnam date', () => {
  assert.deepEqual(effectiveQuery({ ...base, date: '2027-03-01' }), {
    ...base,
    date: '2027-03-01',
    basis: 'DATE',
  });
  // 17:00 UTC is midnight in Vietnam (UTC+07:00, no daylight saving).
  assert.equal(vietnamDateOf('2027-01-31T16:59:59Z'), '2027-01-31');
  assert.equal(vietnamDateOf('2027-01-31T17:00:00Z'), '2027-02-01');
  assert.equal(vietnamDateOf('2027-02-01T00:30:00+07:00'), '2027-02-01');
  assert.equal(vietnamDateOf('2027-01-31T23:30:00.123456789-05:00'), '2027-02-01');
  assert.equal(vietnamDateOf('2028-02-28T18:00:00Z'), '2028-02-29');
  const upper = effectiveQuery({
    ...base,
    carrier_account_id: ACCOUNT.toUpperCase(),
    at: '2027-12-31T17:00:00Z',
  });
  assert.deepEqual(upper, { ...base, date: '2028-01-01', basis: 'INSTANT_VN' });
});

test('AC-RATE-04-02 impossible dates and instants are rejected, never normalized', () => {
  for (const bad of [
    '2027-02-29',
    '2027-02-30',
    '2027-13-01',
    '1969-12-31',
    '2027-1-01',
    ' 2027-01-01',
  ])
    assert.equal(parseDate(bad), null, bad);
  for (const bad of [
    '2027-02-30T00:00:00Z',
    '2027-01-01T24:00:00Z',
    '2027-01-01T23:60:00Z',
    '2027-01-01T23:59:60Z',
    '2027-01-01T10:00:00',
    '2027-01-01T10:00:00+24:00',
    '2027-01-01 10:00:00Z',
    '2027-01-01t10:00:00z',
    // Valid instants whose Vietnam date leaves 1970..9999 (round-1 review P1): never `+010000-01`.
    '9999-12-31T17:00:00Z',
    '9999-12-31T23:59:59-05:00',
    '1970-01-01T00:00:00+14:00',
  ])
    assert.equal(vietnamDateOf(bad), null, bad);
  // The edges of the range stay accepted.
  assert.equal(vietnamDateOf('9999-12-31T16:59:59Z'), '9999-12-31');
  assert.equal(vietnamDateOf('1970-01-01T00:00:00+07:00'), '1970-01-01');
  assert.equal(parseDate('9999-12-31'), '9999-12-31');
  assert.equal(parseDate('1970-01-01'), '1970-01-01');
  assert.deepEqual(
    rejection(() => effectiveQuery({ ...base, at: '9999-12-31T17:00:00Z' })),
    {
      status: 400,
      field: 'at',
      code: 'INVALID_VALUE',
    }
  );
});

test('AC-RATE-04-03 the query is closed and strict, reported by field without echoing values', () => {
  const cases: [Record<string, unknown>, string, string][] = [
    [{ ...base, date: '2027-01-01', merchant_id: 'SECRET-MARKER' }, 'query', 'UNKNOWN_FIELD'],
    [{ ...base, date: '2027-01-01', 'SECRET-MARKER': '1' }, 'query', 'UNKNOWN_FIELD'],
    [{ service_code: 'STANDARD', date: '2027-01-01' }, 'carrier_account_id', 'REQUIRED'],
    [
      { ...base, carrier_account_id: 'SECRET-MARKER', date: '2027-01-01' },
      'carrier_account_id',
      'INVALID_VALUE',
    ],
    [
      { ...base, carrier_account_id: [ACCOUNT, ACCOUNT], date: '2027-01-01' },
      'carrier_account_id',
      'INVALID_VALUE',
    ],
    [{ carrier_account_id: ACCOUNT, date: '2027-01-01' }, 'service_code', 'REQUIRED'],
    [{ ...base, service_code: 'standard', date: '2027-01-01' }, 'service_code', 'INVALID_VALUE'],
    [
      { ...base, service_code: { a: 'SECRET-MARKER' }, date: '2027-01-01' },
      'service_code',
      'INVALID_VALUE',
    ],
    [{ ...base }, 'date', 'REQUIRED'],
    [{ ...base, date: '2027-01-01', at: '2027-01-01T00:00:00Z' }, 'at', 'CONFLICTING_DATE_BASIS'],
    [{ ...base, date: '2027-02-30' }, 'date', 'INVALID_VALUE'],
    [{ ...base, date: ['2027-01-01', '2027-06-01'] }, 'date', 'INVALID_VALUE'],
    [{ ...base, at: 'SECRET-MARKER' }, 'at', 'INVALID_VALUE'],
    // Express's simple query parser keeps brackets literally (round-1 review P1): 400 on that field.
    [{ ...base, 'date[]': '2027-01-01' }, 'date', 'INVALID_VALUE'],
    [{ ...base, date: '2027-01-01', 'date[]': '2027-06-01' }, 'date', 'INVALID_VALUE'],
    [{ ...base, 'at[0]': '2027-01-01T00:00:00Z' }, 'at', 'INVALID_VALUE'],
    [{ ...base, date: '2027-01-01', 'service_code[x]': 'A' }, 'service_code', 'INVALID_VALUE'],
    [
      { ...base, 'carrier_account_id[]': ACCOUNT, date: '2027-01-01' },
      'carrier_account_id',
      'INVALID_VALUE',
    ],
    [{ ...base, date: '2027-01-01', 'SECRET-MARKER[]': '1' }, 'query', 'UNKNOWN_FIELD'],
    [{ ...base, date: '2027-01-01', '[date]': '1' }, 'query', 'UNKNOWN_FIELD'],
  ];
  for (const [query, field, code] of cases) {
    const got = rejection(() => effectiveQuery(query));
    assert.deepEqual(got, { status: 400, field, code }, JSON.stringify(query));
  }
});

test('AC-RATE-04-04 one covering version is returned; two fail closed instead of picking', () => {
  assert.equal(coverageOf([]), null);
  const row = {
    id: ACCOUNT,
    version: 3,
    effective_from: new Date('2027-01-01T00:00:00Z'),
    effective_to: null,
  };
  assert.deepEqual(coverageOf([row]), {
    id: ACCOUNT,
    version: 3,
    effective_from: '2027-01-01',
    effective_to: null,
  });
  const err = rejection(() => coverageOf([row, { ...row, version: 2 }]));
  assert.equal(err.status, 500);
});

const actor: RateActor = {
  userId: '11111111-1111-4111-8111-111111111111',
  merchantId: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  role: 'ACCOUNTANT',
} as RateActor;

/** A transaction double recording the reads; `perms` and `scopes` shape the caller. */
function harness(perms: string[], scopes: string[], accountExists = true) {
  const calls: string[] = [];
  let versionWhere: Record<string, unknown> | undefined;
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'active', merchant_id: actor.merchantId }),
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        carrier_account_scopes: scopes,
      }),
    },
    carrierAccount: {
      findFirst: async () => {
        calls.push('account');
        return accountExists ? { id: ACCOUNT } : null;
      },
    },
    rateContractVersion: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        calls.push('versions');
        versionWhere = args.where;
        return [];
      },
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown, opts: { isolationLevel: string }) => {
      assert.equal(opts.isolationLevel, 'RepeatableRead');
      return fn(tx);
    },
  } as unknown as PrismaService;
  const rbac = { getActorPermissions: async () => perms } as unknown as RbacService;
  return { service: new RateEffectiveService(db, rbac), calls, where: () => versionWhere };
}

const VIEW = 'reconciliation:view_contract_rates';
const reject = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return { status: err.getStatus(), code: err.code };
  }
  assert.fail('expected a rejection');
};

test('AC-RATE-04-01 only APPROVED versions whose inclusive range holds the date are selected', async () => {
  const h = harness([VIEW], ['*']);
  const out = await h.service.select(actor, { ...base, date: '2027-03-01' });
  assert.deepEqual(out, {
    ...base,
    date: '2027-03-01',
    basis: 'DATE',
    coverage: 'UNCOVERED',
    version: null,
  });
  const on = new Date('2027-03-01T00:00:00Z');
  assert.deepEqual(h.where(), {
    merchant_id: actor.merchantId,
    carrier_account_id: ACCOUNT,
    service_code: 'STANDARD',
    status: 'APPROVED',
    effective_from: { lte: on },
    OR: [{ effective_to: null }, { effective_to: { gte: on } }],
  });
});

test('AC-RATE-04-05 the grant is checked before the query, and scope before any version read', async () => {
  const noView = harness([], ['*']);
  assert.deepEqual(await reject(noView.service.select(actor, { 'SECRET-MARKER': '1' })), {
    status: 403,
    code: 'FORBIDDEN',
  });
  const scoped = harness([VIEW], ['44444444-4444-4444-8444-444444444444']);
  assert.deepEqual(await reject(scoped.service.select(actor, { ...base, date: '2027-01-01' })), {
    status: 404,
    code: 'NOT_FOUND',
  });
  assert.deepEqual(scoped.calls, []);
  const missing = harness([VIEW], [ACCOUNT], false);
  assert.equal(
    (await reject(missing.service.select(actor, { ...base, date: '2027-01-01' }))).status,
    404
  );
  assert.deepEqual(missing.calls, ['account']);
});

test('the effective route is registered before the version id route', () => {
  const names = Object.getOwnPropertyNames(RateVersionsController.prototype);
  assert.ok(names.indexOf('selectEffective') < names.indexOf('get'));
  assert.equal(
    Reflect.getMetadata('path', RateVersionsController.prototype.selectEffective),
    'effective'
  );
});
