import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  WAYBILL_TRIM_CHARS,
  decideExactMatch,
  matchQuery,
  normalizeWaybill,
  rawQuery,
} from './waybill-match';
import { registerWaybillMatchBodyGuard } from './waybill-match-body-guard';
import { CANDIDATE_LIMIT, WaybillMatchService } from './waybill-match.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const ACCOUNT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';

const row = (id: string, tracking_code: string, warehouse_id: string | null = WH_A) => ({
  id,
  order_id: USER,
  order_code: `ORD-${id}`,
  carrier_code: 'GHN',
  tracking_code,
  current_status: 'DELIVERED',
  branch_id: null,
  warehouse_id,
});

function fieldCodes(run: () => unknown) {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    return (err.fields ?? []).map((f) => `${f.field}:${f.code}`);
  }
  assert.fail('expected a 400');
}

test('AC-MAT-01-01 normalization v1 trims and upper-cases, and never rewrites inner characters', () => {
  assert.equal(normalizeWaybill('  ghn-123.ab/9_x \t'), 'GHN-123.AB/9_X');
  assert.equal(normalizeWaybill('GHN123'), 'GHN123');
  for (const bad of ['', '   ', 'GHN 123', '-GHN', 'GHNı23', 'ＧＨＮ123', 'A'.repeat(65), 7, null])
    assert.equal(normalizeWaybill(bad), null, String(bad));
  assert.equal(normalizeWaybill('A'.repeat(64)), 'A'.repeat(64));
});

test('AC-MAT-01-01 the SQL trim set is exactly what normalization v1 (String.prototype.trim) strips', () => {
  const stripped: string[] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const c = String.fromCodePoint(cp);
    if (`${c}x`.trim() === 'x') stripped.push(c);
  }
  assert.deepEqual(Array.from(WAYBILL_TRIM_CHARS).sort(), stripped.sort());
  const twins = [row('a', '\tGHN1\n'), row('b', 'GHN1')];
  assert.equal(decideExactMatch('GHN1', twins, false).status, 'AMBIGUOUS');
});

test('AC-MAT-01-04 the query takes one account UUID and one waybill and echoes no value', () => {
  assert.deepEqual(matchQuery({ carrier_account_id: ACCOUNT.toUpperCase(), waybill: ' ghn1 ' }), {
    carrierAccountId: ACCOUNT,
    waybill: 'GHN1',
    sourceOrderId: null,
  });
  assert.deepEqual(
    fieldCodes(() => matchQuery({})),
    ['carrier_account_id:REQUIRED', 'waybill:REQUIRED']
  );
  assert.deepEqual(
    fieldCodes(() => matchQuery({ carrier_account_id: [ACCOUNT, ACCOUNT], waybill: ['A', 'B'] })),
    ['carrier_account_id:INVALID_FORMAT', 'waybill:INVALID_FORMAT']
  );
  assert.deepEqual(
    fieldCodes(() => matchQuery({ carrier_account_id: ACCOUNT, waybill: 'A', phone: '0901' })),
    ['query:UNKNOWN_FIELD']
  );
  const err = (() => {
    try {
      matchQuery({ carrier_account_id: 'x', waybill: '0901234567 SECRET' });
    } catch (e) {
      return e as CanonicalApiException;
    }
  })();
  assert.doesNotMatch(JSON.stringify(err?.getResponse()), /0901234567|SECRET/);
});

test('AC-MAT-01-04 a key past the 1000th pair is still refused; a repeated key stays an array', () => {
  const flood = `/api/v1/waybill-matches?carrier_account_id=${ACCOUNT}&waybill=ABC${'&'.repeat(1000)}unknown=1`;
  assert.deepEqual(
    fieldCodes(() => matchQuery(rawQuery(flood))),
    ['query:UNKNOWN_FIELD']
  );
  assert.deepEqual(
    fieldCodes(() => matchQuery(rawQuery(`/x?carrier_account_id=${ACCOUNT}&waybill=A&waybill=B`))),
    ['waybill:INVALID_FORMAT']
  );
  assert.deepEqual(matchQuery(rawQuery(`/x?carrier_account_id=${ACCOUNT}&waybill=+ghn1+`)), {
    carrierAccountId: ACCOUNT,
    waybill: 'GHN1',
    sourceOrderId: null,
  });
  // Review round 3: a second `?` is part of the first key, never stripped.
  assert.ok(
    fieldCodes(() =>
      matchQuery(rawQuery(`/x??carrier_account_id=${ACCOUNT}&waybill=ABC`))
    ).includes('query:UNKNOWN_FIELD')
  );
});

test('AC-MAT-01-02 one exact candidate matches; none is NO_MATCH; two or a capped read is AMBIGUOUS', () => {
  assert.equal(decideExactMatch('GHN1', [row('a', 'GHN1')], false).shipment?.id, 'a');
  assert.equal(decideExactMatch('GHN1', [row('a', ' ghn1 ')], false).status, 'MATCHED');
  assert.deepEqual(decideExactMatch('GHN1', [], false), { status: 'NO_MATCH', shipment: null });
  assert.deepEqual(decideExactMatch('GHN1', [row('a', 'GHN1'), row('b', 'ghn1')], false), {
    status: 'AMBIGUOUS',
    shipment: null,
  });
  assert.equal(decideExactMatch('GHN1', [row('a', 'GHN1')], true).status, 'AMBIGUOUS');
  // A row the database's case rules let through but v1 does not normalize to the waybill.
  assert.equal(decideExactMatch('GHNI', [row('a', 'GHNı')], false).status, 'NO_MATCH');
  assert.equal(decideExactMatch('GHN1', [row('a', 'GHN1-2')], false).status, 'NO_MATCH');
});

function fixture(candidates: ReturnType<typeof row>[], opts: { account?: boolean } = {}) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const accountWheres: unknown[] = [];
  const user = async () => ({
    role: 'ACCOUNTANT',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
    carrier_account_scopes: ['*'],
  });
  const rows = (where: { OR: { id?: { in: string[] }; code?: { in: string[] } }[] }) =>
    [WH_A, WH_B]
      .map((id) => ({ id, code: id }))
      .filter((r) => where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code)));
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findFirst: user, findUnique: user },
    warehouse: { findMany: async ({ where }: never) => rows(where) },
    branch: { findMany: async () => [] },
    carrierAccount: {
      findFirst: async ({ where }: { where: unknown }) => {
        accountWheres.push(where);
        return opts.account === false ? null : { id: ACCOUNT };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push({ sql: strings.join('?'), values });
      return candidates;
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => ['reconciliation:run_review_audit'] };
  const service = new WaybillMatchService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' } as never;
  return { service, actor, queries, accountWheres };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-MAT-01-03 candidates are read for the session shop and the one account only', async () => {
  const f = fixture([row('a', 'GHN1')]);
  const result = await f.service.match(f.actor, {
    carrierAccountId: ACCOUNT,
    waybill: 'GHN1',
    sourceOrderId: null,
  });
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.shipment?.id, 'a');
  assert.equal(f.queries.length, 1);
  assert.match(f.queries[0].sql, /merchant_id = \?::uuid\s+AND carrier_account_id = \?::uuid/);
  // The stored code is trimmed of the same set v1 trims, so a tab-wrapped twin stays a candidate.
  assert.match(f.queries[0].sql, /upper\(btrim\(tracking_code, \?::text\) COLLATE "C"\) = \?/);
  assert.deepEqual(f.queries[0].values, [
    SHOP,
    ACCOUNT,
    WAYBILL_TRIM_CHARS,
    'GHN1',
    CANDIDATE_LIMIT + 1,
  ]);
  assert.match(JSON.stringify(f.accountWheres[0]), new RegExp(`"merchant_id":"${SHOP}"`));
});

test('AC-MAT-01-05 an unknown account or a match outside the warehouse scope is a 404', async () => {
  const missing = fixture([row('a', 'GHN1')], { account: false });
  const query = { carrierAccountId: ACCOUNT, waybill: 'GHN1', sourceOrderId: null };
  assert.equal(await status(missing.service.match(missing.actor, query)), 404);
  assert.equal(missing.queries.length, 0);
  const hidden = fixture([row('a', 'GHN1', WH_B)]);
  assert.equal(await status(hidden.service.match(hidden.actor, query)), 404);
  // AMBIGUOUS names no shipment, so it is answered whatever the candidates' scope.
  const twin = fixture([row('a', 'GHN1', WH_B), row('b', 'ghn1')]);
  assert.equal((await twin.service.match(twin.actor, query)).shipment, null);
});

test('AC-MAT-01-04 a body in any form is refused; a decimal zero length is no body', () => {
  const passes = (headers: Record<string, string>, url = '/api/v1/waybill-matches?x=1') => {
    let passed = false;
    const app = {
      use: (fn: (req: unknown, res: unknown, next: () => void) => void) =>
        fn(
          { method: 'GET', url, headers, resume: () => undefined },
          { writeHead: () => undefined, end: () => undefined },
          () => (passed = true)
        ),
    };
    registerWaybillMatchBodyGuard(app);
    return passed;
  };
  assert.equal(passes({}), true);
  for (const length of ['0', '00']) assert.equal(passes({ 'content-length': length }), true);
  for (const length of ['1', '-0', 'abc'])
    assert.equal(passes({ 'content-length': length }), false, length);
  assert.equal(passes({ 'transfer-encoding': 'chunked' }), false);
  assert.equal(passes({ 'content-length': '5' }, '/API/V1/Waybill-Matches/'), false);
  assert.equal(passes({ 'content-length': '5' }, '/api/v1/orders'), true);
});
