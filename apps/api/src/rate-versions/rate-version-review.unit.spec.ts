import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { isReviewTarget, rewriteRateVersionPath } from './rate-version-body-parser';
import { emptyReviewInput, rejectReviewInput } from './rate-version-review-input';
import { APPROVE_PERMISSION, RateVersionReviewService } from './rate-version-review.service';
import { AUTHOR_PERMISSION, type RateActor } from './rate-versions.service';

const merchantId = randomUUID();
const author = randomUUID();
const reviewer = randomUUID();
const accountA = randomUUID();
const accountB = randomUUID();

type Harness = {
  service: RateVersionReviewService;
  updates: Record<string, unknown>[];
  audits: Record<string, any>[];
  isolation: unknown[];
};

/** A fake transaction holding one rate version row; it records writes, isolation and audit. */
function harness(opts: {
  status: string;
  perms: string[];
  submittedBy?: string | null;
  scopes?: string[];
  account?: string;
  source?: string;
  /** FEAT-RATE-05 A2: stored rules and test examples of the version. */
  rules?: Record<string, unknown>[];
  examples?: Record<string, unknown>[];
}): Harness {
  const updates: Record<string, unknown>[] = [];
  const audits: Record<string, any>[] = [];
  const isolation: unknown[] = [];
  const row = {
    id: randomUUID(),
    merchant_id: merchantId,
    carrier_account_id: opts.account ?? accountA,
    service_code: 'STANDARD',
    version: 1,
    status: opts.status,
    effective_from: new Date('2027-01-01T00:00:00Z'),
    effective_to: null,
    source_reference: opts.source ?? 'Phu luc 2',
    volumetric_divisor: 5000,
    weight_rounding_step_g: 500,
    vat_rate_bps: 800,
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
    created_by: author,
    created_at: new Date('2026-12-03T00:00:00Z'),
    submitted_by: opts.submittedBy === undefined ? author : opts.submittedBy,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
  };
  const tx = {
    $queryRaw: () => Promise.resolve([row]),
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
    },
    rateContractVersion: {
      updateMany: ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return Promise.resolve({ count: 1 });
      },
      findFirstOrThrow: () =>
        Promise.resolve({
          ...row,
          ...updates.at(-1),
          rules: opts.rules ?? [],
          test_examples: opts.examples ?? [],
        }),
    },
    // D9 (Slice A2): approval finds the service in the catalog; rate-version-catalog spec covers misses.
    carrierAccount: { findFirst: () => Promise.resolve({ carrier_code: 'GHN' }) },
    carrierCatalogLive: {
      findUniqueOrThrow: async () => ({ catalogRevision: 'CATALOG-2027-01-01' }),
    },
    carrierService: { findFirst: () => Promise.resolve({ id: randomUUID() }) },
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
  };
  const service = new RateVersionReviewService(db as never, rbac as never);
  return { service, updates, audits, isolation };
}

const actor = (userId: string): RateActor =>
  ({ userId, merchantId, sessionId: randomUUID(), role: 'ACCOUNTANT' }) as RateActor;

async function rejectsWith(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(
    promise,
    (err: unknown) =>
      err instanceof CanonicalApiException && err.getStatus() === status && err.code === code
  );
}

test('AC-RATE-03-02 the author or submitter can never approve or reject their own version', async () => {
  const both = [AUTHOR_PERMISSION, APPROVE_PERMISSION];
  const own = harness({ status: 'PENDING_REVIEW', perms: both });
  await rejectsWith(
    own.service.approve(actor(author), randomUUID(), 'c'),
    403,
    'SELF_REVIEW_FORBIDDEN'
  );
  await rejectsWith(
    own.service.reject(actor(author.toUpperCase()), randomUUID(), 'x', 'c'),
    403,
    'SELF_REVIEW_FORBIDDEN'
  );
  const submitter = harness({ status: 'PENDING_REVIEW', perms: both, submittedBy: reviewer });
  await rejectsWith(
    submitter.service.approve(actor(reviewer), randomUUID(), 'c'),
    403,
    'SELF_REVIEW_FORBIDDEN'
  );
  assert.equal(own.updates.length + submitter.updates.length, 0, 'nothing is written');
});

test('AC-RATE-03-01 a different reviewer approves in READ COMMITTED with a masked audit row', async () => {
  const h = harness({ status: 'PENDING_REVIEW', perms: [APPROVE_PERMISSION] });
  const correlation = randomUUID();
  const view = await h.service.approve(actor(reviewer), randomUUID(), correlation);
  assert.equal(view.status, 'APPROVED');
  assert.equal(view.reviewed_by, reviewer);
  assert.deepEqual(h.isolation, ['ReadCommitted']);
  assert.equal(h.audits[0].action, 'rate_version.approved');
  assert.equal(h.audits[0].new_value.correlation_id, correlation);
  assert.equal(h.audits[0].new_value.to_status, 'APPROVED');

  const r = harness({ status: 'PENDING_REVIEW', perms: [APPROVE_PERMISSION] });
  const rejected = await r.service.reject(actor(reviewer), randomUUID(), 'Sai SECRET-MARKER', 'x');
  assert.equal(rejected.review_note, 'Sai SECRET-MARKER');
  assert.doesNotMatch(JSON.stringify(r.audits), /SECRET-MARKER|Phu luc/);
  assert.equal(r.audits[0].reason, null, 'a non-UUID correlation id stays out of audit');
  assert.equal(r.audits[0].new_value.reason_present, true);
});

test('AC-RATE-03-03 submit needs the author grant and a DRAFT; other states are 409', async () => {
  const draft = harness({ status: 'DRAFT', perms: [AUTHOR_PERMISSION], submittedBy: null });
  const submitted = await draft.service.submit(actor(author), randomUUID(), 'c');
  assert.equal(submitted.status, 'PENDING_REVIEW');
  assert.equal(submitted.submitted_by, author);
  const noGrant = harness({ status: 'DRAFT', perms: [APPROVE_PERMISSION], submittedBy: null });
  await rejectsWith(noGrant.service.submit(actor(author), randomUUID(), 'c'), 403, 'FORBIDDEN');
  const approved = harness({ status: 'APPROVED', perms: [APPROVE_PERMISSION] });
  await rejectsWith(
    approved.service.approve(actor(reviewer), randomUUID(), 'c'),
    409,
    'INVALID_STATE_TRANSITION'
  );
  await rejectsWith(
    approved.service.reject(actor(reviewer), randomUUID(), 'x', 'c'),
    409,
    'INVALID_STATE_TRANSITION'
  );
  const authorOnly = harness({ status: 'PENDING_REVIEW', perms: [AUTHOR_PERMISSION] });
  await rejectsWith(
    authorOnly.service.approve(actor(reviewer), randomUUID(), 'c'),
    403,
    'FORBIDDEN'
  );
});

test('AC-RATE-03-04 out-of-grant and malformed ids are the canonical 404', async () => {
  const scoped = harness({
    status: 'PENDING_REVIEW',
    perms: [APPROVE_PERMISSION],
    scopes: [accountB],
  });
  await rejectsWith(scoped.service.approve(actor(reviewer), randomUUID(), 'c'), 404, 'NOT_FOUND');
  const malformed = harness({ status: 'PENDING_REVIEW', perms: [APPROVE_PERMISSION] });
  await rejectsWith(malformed.service.approve(actor(reviewer), 'invalid', 'c'), 404, 'NOT_FOUND');
  assert.equal(scoped.updates.length + malformed.updates.length, 0);
});

test('AC-RATE-03-05 review bodies are closed and reasons bounded, never echoing values', () => {
  emptyReviewInput(undefined);
  emptyReviewInput({});
  const fieldOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 400);
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
      return err.fields?.[0]?.field;
    }
    return undefined;
  };
  assert.equal(
    fieldOf(() => emptyReviewInput({ 'SECRET-MARKER': 1 })),
    'body'
  );
  assert.equal(
    fieldOf(() => emptyReviewInput([])),
    'body'
  );
  assert.equal(
    fieldOf(() => rejectReviewInput({})),
    'reason'
  );
  assert.equal(
    fieldOf(() => rejectReviewInput({ reason: 'ok', 'SECRET-MARKER': 1 })),
    'body'
  );
  assert.equal(
    fieldOf(() => rejectReviewInput({ reason: '   ' })),
    'reason'
  );
  assert.equal(
    fieldOf(() => rejectReviewInput({ reason: 'a\u0000b' })),
    'reason'
  );
  assert.equal(
    fieldOf(() => rejectReviewInput({ reason: 7 })),
    'reason'
  );
  assert.equal(
    fieldOf(() => rejectReviewInput({ reason: 'x'.repeat(501) })),
    'reason'
  );
  // 500 code points after NFC pass even when the decomposed wire form is longer.
  const decomposed = 'é'.repeat(500);
  assert.equal(rejectReviewInput({ reason: decomposed }).reason, 'é'.repeat(500));
  assert.equal(rejectReviewInput({ reason: ' Sai giá ' }).reason, ' Sai giá ');
});

test('AC-RATE-03-04 review targets are read strictly and %FF ids reach the canonical 404', () => {
  const post = (originalUrl: string) =>
    isReviewTarget(Object.assign({ method: 'POST', originalUrl }) as never);
  assert.equal(post('/api/v1/rates/versions/abc/approve'), true);
  assert.equal(post('http://shipde.test/API/v1/rates/versions/abc/Reject/?x=1'), true);
  assert.equal(post('/api/v1/rates/versions'), false);
  assert.equal(post('/api/v1/rates/versions/abc/publish'), false);
  assert.equal(
    rewriteRateVersionPath('/api/v1/rates/versions/%FF/submit'),
    '/api/v1/rates/versions/invalid/submit'
  );
  assert.equal(
    rewriteRateVersionPath('/api/v1/rates/versions/%E0%A4/approve?x=1'),
    '/api/v1/rates/versions/invalid/approve?x=1'
  );
});

test('AC-RATE-03-03 a grandfathered DRAFT with a blank source reference cannot be submitted (D3)', async () => {
  // Written before FEAT-RATE-03 under the btrim-only CHECK; still readable, never submittable.
  const h = harness({
    status: 'DRAFT',
    perms: [AUTHOR_PERMISSION],
    submittedBy: null,
    source: '\u00a0',
  });
  await rejectsWith(
    h.service.submit(actor(author), randomUUID(), 'c'),
    409,
    'INVALID_STATE_TRANSITION'
  );
  assert.equal(h.updates.length, 0, 'nothing is written, so the database CHECK is never hit');
});

/** GOLD-1 INTRA_PROVINCE as stored rows: 500/1000/2000 g brackets, 2,500 per extra 500 g. */
const goldRules = [500, 1000, 2000].map((to, i) => ({
  zone: 'INTRA_PROVINCE',
  weight_to_g: to,
  fee_vnd: BigInt([15000, 18000, 22000][i]),
  step_g: i === 2 ? 500 : null,
  step_fee_vnd: i === 2 ? 2500n : null,
}));
const storedExample = (expected: bigint | null, zone = 'INTRA_PROVINCE') => ({
  id: randomUUID(),
  version_id: randomUUID(),
  name: 'GX-03 SECRET-NAME',
  zone,
  actual_weight_g: 3200,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  expected_total_vnd: expected,
  created_by: author,
  created_at: new Date('2026-12-04T00:00:00Z'),
});

test('AC-RATE-05-10 approval re-runs every stored example; one failure blocks it and writes nothing', async () => {
  const pass = [storedExample(31860n), storedExample(null, 'SPECIAL')];
  const ok = harness({
    status: 'PENDING_REVIEW',
    perms: [APPROVE_PERMISSION],
    rules: goldRules,
    examples: pass,
  });
  const view = await ok.service.approve(actor(reviewer), randomUUID(), randomUUID());
  assert.equal(view.status, 'APPROVED');
  assert.equal(ok.audits[0].new_value.examples_checked, 2);
  assert.doesNotMatch(JSON.stringify(ok.audits), /SECRET-NAME/);

  const wrong = storedExample(31861n);
  const bad = harness({
    status: 'PENDING_REVIEW',
    perms: [APPROVE_PERMISSION],
    rules: goldRules,
    examples: [pass[0], wrong],
  });
  await assert.rejects(bad.service.approve(actor(reviewer), randomUUID(), 'c'), (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 409);
    assert.equal(err.code, 'RATE_EXAMPLES_FAILED');
    assert.deepEqual(err.fields, [
      { field: 'examples', code: 'EXPECTATION_MISMATCH', message: wrong.id },
    ]);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-NAME|31861/);
    return true;
  });
  assert.equal(bad.updates.length + bad.audits.length, 0, 'nothing is written');

  // Reject is not gated: a failing example is a reason to reject, not a blocker.
  const rejecting = harness({
    status: 'PENDING_REVIEW',
    perms: [APPROVE_PERMISSION],
    rules: goldRules,
    examples: [wrong],
  });
  const rejected = await rejecting.service.reject(actor(reviewer), randomUUID(), 'Sai', 'c');
  assert.equal(rejected.status, 'REJECTED');
});
