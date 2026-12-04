import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { isReviewTarget, rewriteRateVersionPath } from './rate-version-body-parser';
import { runExamples } from './rate-test-example-check';
import { rateTestExampleInput, type RateTestExampleInput } from './rate-test-example-input';
import { MAX_EXAMPLES_PER_VERSION, RateTestExamplesService } from './rate-test-examples.service';
import { AUTHOR_PERMISSION, VIEW_PERMISSION, type RateActor } from './rate-versions.service';

const merchantId = randomUUID();
const author = randomUUID();
const accountA = randomUUID();
const versionId = randomUUID();

/** GOLD-1 (FEAT-RATE-02) as stored rows: INTRA_PROVINCE with an extra step, INTER_REGION without. */
const rules = [
  ['INTRA_PROVINCE', 500, 15000n, null, null],
  ['INTRA_PROVINCE', 1000, 18000n, null, null],
  ['INTRA_PROVINCE', 2000, 22000n, 500, 2500n],
  ['INTER_REGION', 500, 30000n, null, null],
  ['INTER_REGION', 1000, 35000n, null, null],
].map(([zone, weight_to_g, fee_vnd, step_g, step_fee_vnd]) => ({
  zone,
  weight_to_g,
  fee_vnd,
  step_g,
  step_fee_vnd,
}));

const version = {
  id: versionId,
  merchant_id: merchantId,
  carrier_account_id: accountA,
  service_code: 'STANDARD',
  version: 1,
  status: 'DRAFT',
  effective_from: new Date('2027-01-01T00:00:00Z'),
  effective_to: null,
  source_reference: 'Phu luc 2',
  volumetric_divisor: 5000,
  weight_rounding_step_g: 500,
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  created_by: author,
  created_at: new Date('2026-12-03T00:00:00Z'),
  submitted_by: null,
  submitted_at: null,
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
  rules,
};

const stored = (over: Record<string, unknown>) => ({
  id: randomUUID(),
  merchant_id: merchantId,
  version_id: versionId,
  name: 'GX-03',
  zone: 'INTRA_PROVINCE',
  actual_weight_g: 3200,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  expected_total_vnd: 31860n,
  created_by: author,
  created_at: new Date('2026-12-04T00:00:00Z'),
  ...over,
});

/** A fake transaction around one version row; it records SQL, inserts, audit and isolation. */
function harness(opts: {
  perms: string[];
  status?: string;
  found?: boolean;
  scopes?: string[];
  existing?: Record<string, unknown>[];
}) {
  const sql: string[] = [];
  const inserts: Record<string, any>[] = [];
  const audits: Record<string, any>[] = [];
  const isolation: unknown[] = [];
  const existing = opts.existing ?? [];
  const tx = {
    $queryRaw: (parts: TemplateStringsArray) => {
      sql.push(parts.join('?'));
      return Promise.resolve(
        opts.found === false
          ? []
          : [{ id: versionId, status: opts.status ?? 'DRAFT', account: accountA }]
      );
    },
    deviceSession: {
      findFirst: () =>
        Promise.resolve({
          status: 'ACTIVE',
          expires_at: new Date(Date.now() + 3_600_000),
          last_active_at: new Date(),
        }),
    },
    user: {
      findFirst: () =>
        Promise.resolve({
          role: 'ACCOUNTANT',
          custom_role_id: randomUUID(),
          carrier_account_scopes: opts.scopes ?? ['*'],
        }),
      findUnique: () => Promise.resolve({ status: 'ACTIVE', merchant_id: merchantId }),
    },
    rateTestExample: {
      count: () => Promise.resolve(existing.length),
      findFirst: ({ where }: { where: { name: string } }) =>
        Promise.resolve(existing.find((e) => e.name === where.name) ?? null),
      create: ({ data }: { data: Record<string, unknown> }) => {
        const row = stored({ ...data, id: randomUUID() });
        inserts.push(row);
        return Promise.resolve(row);
      },
    },
    rateContractVersion: {
      findFirstOrThrow: () => Promise.resolve(version),
      findFirst: () =>
        Promise.resolve(opts.found === false ? null : { ...version, test_examples: existing }),
    },
    auditLog: {
      create: ({ data }: { data: Record<string, any> }) => {
        audits.push(data);
        return Promise.resolve(data);
      },
    },
  };
  const db = {
    $transaction: (fn: (t: typeof tx) => Promise<unknown>, o: { isolationLevel?: unknown }) => {
      isolation.push(o?.isolationLevel);
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: () => Promise.resolve({ permSet: new Set(opts.perms) }),
    getActorPermissions: () => Promise.resolve(opts.perms),
  };
  const service = new RateTestExamplesService(db as never, rbac as never);
  return { service, sql, inserts, audits, isolation };
}

const actor = {
  userId: author,
  merchantId,
  sessionId: randomUUID(),
  role: 'ACCOUNTANT',
} as RateActor;
const gx03 = { name: 'GX-03 SECRET-NAME', zone: 'INTRA_PROVINCE', actual_weight_g: 3200 };

async function rejectsWith(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(
    promise,
    (err: unknown) =>
      err instanceof CanonicalApiException && err.getStatus() === status && err.code === code
  );
}

function badInput(body: unknown, field: string, code = 'INVALID_VALUE') {
  assert.throws(
    () => rateTestExampleInput(body),
    (err: unknown) => {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 400);
      assert.deepEqual(
        err.fields?.map((f) => [f.field, f.code]),
        [[field, code]],
        JSON.stringify(body)
      );
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET|evil/);
      return true;
    }
  );
}

test('AC-RATE-05-07 an author stores GX-03 and GX-04 on a DRAFT, locked, with a nameless audit', async () => {
  const h = harness({ perms: [AUTHOR_PERMISSION] });
  const correlation = randomUUID();
  const input = rateTestExampleInput({ ...gx03, expected_total_vnd: 31860 });
  const first = await h.service.create(actor, versionId.toUpperCase(), () => input, correlation);
  assert.equal(first.passed, true);
  assert.equal(first.calculation.total_vnd, 31860);
  assert.equal(first.example.expected_total_vnd, 31860);
  assert.equal(h.inserts[0].expected_total_vnd, 31860n);
  assert.equal(h.inserts[0].merchant_id, merchantId);
  assert.match(h.sql[0], /FOR SHARE/);
  assert.deepEqual(h.isolation, ['ReadCommitted']);
  assert.equal(h.audits[0].action, 'rate_version.example_added');
  assert.equal(h.audits[0].new_value.expects_total, true);
  assert.equal(h.audits[0].new_value.correlation_id, correlation);
  assert.doesNotMatch(JSON.stringify(h.audits), /SECRET-NAME/);

  const gx04 = rateTestExampleInput({
    name: 'GX-04',
    zone: 'INTER_REGION',
    actual_weight_g: 1400,
    dimensions_cm: null,
    expected_total_vnd: null,
  });
  const second = await harness({ perms: [AUTHOR_PERMISSION] }).service.create(
    actor,
    versionId,
    () => gx04,
    'x'
  );
  assert.equal(second.calculation.outcome, 'DATA_INCOMPLETE');
  assert.equal(second.passed, true);
});

test('AC-RATE-05-08 bodies are strict and named fields only; values are never echoed', () => {
  const ok = { ...gx03, expected_total_vnd: 31860 };
  assert.deepEqual(
    rateTestExampleInput({ ...ok, dimensions_cm: { length: 10, width: 10, height: 10 } })
      .dimensions_cm,
    {
      length: 10,
      width: 10,
      height: 10,
    }
  );
  assert.equal(rateTestExampleInput({ ...ok, name: 'Café' }).name, 'Café');
  badInput({ ...ok, evil: 1 }, 'body', 'UNKNOWN_FIELD');
  badInput([], 'body');
  badInput(
    { zone: 'INTRA_PROVINCE', actual_weight_g: 1, expected_total_vnd: 1 },
    'name',
    'REQUIRED'
  );
  badInput({ ...ok, name: '  \t' }, 'name');
  badInput({ ...ok, name: 'SECRET\u0007' }, 'name');
  badInput({ ...ok, name: 'x'.repeat(121) }, 'name');
  badInput({ ...ok, name: 7 }, 'name');
  badInput({ ...ok, zone: 'evil' }, 'zone');
  badInput({ ...ok, actual_weight_g: Number.NaN }, 'actual_weight_g');
  badInput({ ...ok, actual_weight_g: 1_000_001 }, 'actual_weight_g');
  badInput({ ...ok, actual_weight_g: '300' }, 'actual_weight_g');
  badInput(
    { ...ok, dimensions_cm: { length: 10, width: 10 } },
    'dimensions_cm.height',
    'DIMENSIONS_INCOMPLETE'
  );
  badInput({ ...ok, dimensions_cm: { length: 10, width: 10, height: 0 } }, 'dimensions_cm.height');
  badInput(
    { ...ok, dimensions_cm: { length: 1, width: 1, height: 1, depth: 1 } },
    'dimensions_cm',
    'UNKNOWN_FIELD'
  );
  badInput({ ...gx03 }, 'expected_total_vnd', 'REQUIRED');
  badInput({ ...ok, expected_total_vnd: -1 }, 'expected_total_vnd');
  badInput({ ...ok, expected_total_vnd: 2 ** 53 }, 'expected_total_vnd');
});

test('AC-RATE-05-08 a repeated name, a non-DRAFT version and a 51st example are 409, nothing written', async () => {
  const input = rateTestExampleInput({ ...gx03, expected_total_vnd: 1 });
  const dup = harness({ perms: [AUTHOR_PERMISSION], existing: [stored({ name: gx03.name })] });
  await rejectsWith(
    dup.service.create(actor, versionId, () => input, 'c'),
    409,
    'DUPLICATE_EXAMPLE_NAME'
  );
  const pending = harness({ perms: [AUTHOR_PERMISSION], status: 'PENDING_REVIEW' });
  await rejectsWith(
    pending.service.create(actor, versionId, () => input, 'c'),
    409,
    'INVALID_STATE_TRANSITION'
  );
  const full = harness({
    perms: [AUTHOR_PERMISSION],
    existing: Array.from({ length: MAX_EXAMPLES_PER_VERSION }, (_, i) => stored({ name: `n${i}` })),
  });
  await rejectsWith(
    full.service.create(actor, versionId, () => input, 'c'),
    409,
    'EXAMPLE_LIMIT_REACHED'
  );
  for (const h of [dup, pending, full]) assert.equal(h.inserts.length + h.audits.length, 0);
});

test('AC-RATE-05-09 a viewer lists every example re-run now, with a pass/fail summary', async () => {
  const good = stored({ name: 'GX-03', created_at: new Date('2026-12-04T00:00:00Z') });
  const wrong = stored({
    name: 'GX-02 wrong',
    created_at: new Date('2026-12-04T01:00:00Z'),
    actual_weight_g: 900,
    length_cm: 30,
    width_cm: 20,
    height_cm: 10,
    expected_total_vnd: 23000n,
  });
  const h = harness({ perms: [VIEW_PERMISSION], existing: [wrong, good] });
  const list = await h.service.list(actor, versionId);
  assert.deepEqual(h.isolation, ['RepeatableRead']);
  assert.deepEqual(list.summary, { total: 2, passed: 1, failed: 1 });
  assert.deepEqual(
    list.items.map((i) => [i.example.name, i.passed, i.calculation.total_vnd]),
    [
      ['GX-03', true, 31860],
      ['GX-02 wrong', false, 23760],
    ]
  );
  assert.deepEqual(list.items[1].example.dimensions_cm, { length: 30, width: 20, height: 10 });
  assert.equal(h.inserts.length + h.audits.length, 0, 'nothing is written');
  // A total is expected but the parcel cannot be priced: that is a failure, not a pass.
  const unpriced = runExamples({ ...version, vat_rounding: 'HALF_UP', zones: [] }, [
    stored({ expected_total_vnd: 0n }),
  ]);
  assert.equal(unpriced.items[0].passed, false);
  // No total is expected but GOLD-1 prices the parcel: also a failure.
  const priced = await harness({
    perms: [VIEW_PERMISSION],
    existing: [stored({ expected_total_vnd: null })],
  }).service.list(actor, versionId);
  assert.deepEqual(priced.summary, { total: 1, passed: 0, failed: 1 });
});

test('AC-RATE-05-11 grants first, then the same 404 before the body is read; %FF is routed', async () => {
  let read = 0;
  const readInput = (): RateTestExampleInput => {
    read += 1;
    return rateTestExampleInput({ evil: 1 });
  };
  const viewer = harness({ perms: [VIEW_PERMISSION] });
  await rejectsWith(viewer.service.create(actor, versionId, readInput, 'c'), 403, 'FORBIDDEN');
  await rejectsWith(harness({ perms: [] }).service.list(actor, versionId), 403, 'FORBIDDEN');
  const author = [AUTHOR_PERMISSION];
  for (const [h, id] of [
    [harness({ perms: author, found: false }), versionId],
    [harness({ perms: author, scopes: [randomUUID()] }), versionId],
    [harness({ perms: author }), 'not-a-uuid'],
    [harness({ perms: author }), 'invalid'],
  ] as const) {
    await rejectsWith(h.service.create(actor, id, readInput, 'c'), 404, 'NOT_FOUND');
  }
  await rejectsWith(
    harness({ perms: [VIEW_PERMISSION], found: false }).service.list(actor, versionId),
    404,
    'NOT_FOUND'
  );
  assert.equal(read, 0, 'the body of a request for a foreign id is never read');

  assert.equal(
    rewriteRateVersionPath('/api/v1/rates/versions/%FF/examples'),
    '/api/v1/rates/versions/invalid/examples'
  );
  const post = (url: string) => ({ method: 'POST', url, headers: {} }) as never;
  assert.equal(isReviewTarget(post(`/api/v1/rates/versions/${versionId}/examples`)), true);
  assert.equal(isReviewTarget(post(`http://h/api/v1/rates/versions/${versionId}/EXAMPLES/`)), true);
});
