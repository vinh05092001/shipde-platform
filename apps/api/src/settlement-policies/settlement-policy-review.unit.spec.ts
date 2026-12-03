import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import type { ActorContext } from '../rbac/rbac.dto';
import { emptyReviewInput, rejectInput } from './settlement-policy-review-input';
import { SettlementPolicyReviewService } from './settlement-policy-review.service';
import { rewriteSettlementPolicyPath } from './settlement-policy-path-guard';

const merchantId = randomUUID();
const author = randomUUID();
const reviewer = randomUUID();
const accountId = randomUUID();

type Rec = { steps: string[]; isolation: unknown[]; audits: any[]; updates: number };

function harness(status: string, opts: { overlap?: boolean; submitter?: string } = {}) {
  const rec: Rec = { steps: [], isolation: [], audits: [], updates: 0 };
  const row = {
    id: randomUUID(),
    merchant_id: merchantId,
    carrier_account_id: accountId,
    version: 1,
    status,
    eligibility_days_after_delivery: 1,
    batch_weekdays: [2, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 2,
    holidays: [],
    source_reference: 'Hop dong 0901234567',
    effective_from: new Date('2026-12-01T00:00:00Z'),
    effective_to: null,
    created_by: author,
    created_at: new Date('2026-12-01T00:00:00Z'),
    submitted_by: status === 'DRAFT' ? null : (opts.submitter ?? author),
    submitted_at: status === 'DRAFT' ? null : new Date('2026-12-02T00:00:00Z'),
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
  };
  const tx = {
    $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join('?').replace(/\s+/g, ' ');
      if (sql.includes('FROM carrier_accounts')) rec.steps.push('account-lock');
      else if (sql.includes('JOIN settlement_policy_versions')) {
        rec.steps.push('overlap-read');
        return Promise.resolve(opts.overlap ? [{ id: randomUUID() }] : []);
      } else rec.steps.push('target-lock');
      return Promise.resolve([row]);
    },
    user: {
      findFirst: () =>
        Promise.resolve({
          role: 'OWNER',
          status: 'active',
          custom_role_id: null,
          store_scopes: ['*'],
          warehouse_scopes: ['*'],
          carrier_account_scopes: [],
        }),
    },
    settlementPolicyVersion: {
      findFirst: () => {
        rec.steps.push('grant-read');
        return Promise.resolve({ carrier_account_id: accountId });
      },
      updateMany: () => {
        rec.updates += 1;
        return Promise.resolve({ count: 1 });
      },
      findFirstOrThrow: () => Promise.resolve({ ...row }),
    },
    auditLog: {
      create: ({ data }: { data: any }) => {
        rec.audits.push(data);
        return Promise.resolve(data);
      },
    },
  };
  const db = {
    $transaction: (fn: (t: typeof tx) => Promise<unknown>, o: { isolationLevel?: unknown }) => {
      rec.isolation.push(o?.isolationLevel);
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: (_tx: unknown, actor: ActorContext) => {
      rec.steps.push('actor-lock');
      return Promise.resolve({
        actorSnapshot: { ...actor, role: 'OWNER' },
        effectivePerms: [],
        permSet: new Set([
          'reconciliation:author_rate_policy',
          'reconciliation:approve_rate_policy',
        ]),
      });
    },
  };
  return { service: new SettlementPolicyReviewService(db as any, rbac as any), rec };
}

const as = (userId: string) => ({ userId, merchantId }) as ActorContext;

async function rejects(run: Promise<unknown>, status: number, code: string) {
  await assert.rejects(run, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-SET-01-11 approval reads overlaps after the account lock in READ COMMITTED', async () => {
  const { service, rec } = harness('PENDING_REVIEW');
  const done = await service.approve(as(reviewer), randomUUID(), randomUUID());
  assert.equal(done.status, 'PENDING_REVIEW', 'response is the re-read row');
  // A RepeatableRead snapshot fixed before the lock wait could miss an approval committed meanwhile.
  assert.deepEqual(rec.isolation, ['ReadCommitted']);
  assert.deepEqual(rec.steps, [
    'actor-lock',
    'grant-read',
    'account-lock',
    'grant-read',
    'target-lock',
    'overlap-read',
  ]);
});

test('AC-SET-01-11 an overlapping approved range stops the approval before any write', async () => {
  const { service, rec } = harness('PENDING_REVIEW', { overlap: true });
  await rejects(
    service.approve(as(reviewer), randomUUID(), randomUUID()),
    409,
    'EFFECTIVE_RANGE_OVERLAP'
  );
  assert.equal(rec.updates, 0);
  assert.equal(rec.audits.length, 0);
});

test('AC-SET-01-09 the author or the submitter cannot approve or reject', async () => {
  const submitter = randomUUID();
  for (const self of [author, submitter]) {
    const { service, rec } = harness('PENDING_REVIEW', { submitter });
    await rejects(
      service.approve(as(self), randomUUID(), randomUUID()),
      403,
      'SELF_REVIEW_FORBIDDEN'
    );
    await rejects(
      service.reject(as(self), randomUUID(), 'x', randomUUID()),
      403,
      'SELF_REVIEW_FORBIDDEN'
    );
    assert.equal(rec.updates, 0);
  }
});

test('AC-SET-01-10 a transition from another status is 409 and writes nothing', async () => {
  const { service, rec } = harness('APPROVED');
  await rejects(
    service.submit(as(author), randomUUID(), randomUUID()),
    409,
    'INVALID_STATE_TRANSITION'
  );
  await rejects(
    service.approve(as(reviewer), randomUUID(), randomUUID()),
    409,
    'INVALID_STATE_TRANSITION'
  );
  assert.equal(rec.updates, 0);
  const malformed = harness('DRAFT');
  await rejects(malformed.service.submit(as(author), 'not-a-uuid', randomUUID()), 404, 'NOT_FOUND');
  assert.deepEqual(malformed.rec.steps, ['actor-lock'], 'no policy read for a malformed id');
});

test('AC-SET-01-07 audit rows keep a UUID correlation id only and never the reason text', async () => {
  const cases: Array<[string, (s: SettlementPolicyReviewService, c: string) => Promise<unknown>]> =
    [
      ['DRAFT', (s, c) => s.submit(as(author), randomUUID(), c)],
      ['PENDING_REVIEW', (s, c) => s.approve(as(reviewer), randomUUID(), c)],
      [
        'PENDING_REVIEW',
        (s, c) => s.reject(as(reviewer), randomUUID(), 'Thieu phu luc 0909888777', c),
      ],
    ];
  for (const [status, run] of cases) {
    const { service, rec } = harness(status);
    const uuid = randomUUID();
    await run(service, '0912345678');
    await run(service, uuid);
    const [phone, server] = rec.audits;
    assert.equal(phone.new_value.correlation_id, null);
    assert.equal(phone.reason, null);
    assert.equal(server.reason, `correlation_id:${uuid}`);
    assert.doesNotMatch(JSON.stringify(rec.audits), /0912345678|0909888777|Thieu|Hop dong/);
  }
});

test('AC-SET-01-08 review bodies are closed and the reason is validated without echo', () => {
  emptyReviewInput(undefined);
  emptyReviewInput({});
  const field = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 400);
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET/);
      return err.fields?.[0]?.field;
    }
    assert.fail('expected a validation error');
  };
  // Unknown property names can carry PII (an e-mail as a key): only the fixed label is returned.
  assert.equal(
    field(() => emptyReviewInput({ status: 'APPROVED' })),
    'body'
  );
  assert.equal(
    field(() => rejectInput({ reason: 'Missing attachment', 'customer@example.com': true })),
    'body'
  );
  assert.equal(
    field(() => emptyReviewInput(null)),
    'body'
  );
  assert.equal(
    field(() => emptyReviewInput([])),
    'body'
  );
  assert.equal(
    field(() => rejectInput({ reason: 'ok', merchant_id: merchantId })),
    'body'
  );
  assert.equal(
    field(() => rejectInput(Object.create({ reason: 'inherited' }))),
    'reason'
  );
  for (const reason of ['', '   ', 'SECRET\nx', 'SECRET\u0085', 'a'.repeat(501), 7, null]) {
    assert.equal(
      field(() => rejectInput({ reason })),
      'reason'
    );
  }
  const nfd = '  Lý do  ';
  assert.equal(rejectInput({ reason: nfd }).reason, nfd.normalize('NFC'));
  assert.equal([...rejectInput({ reason: 'é'.repeat(500) }).reason].length, 500);
});

test('AC-SET-01-12 an undecodable policy id reaches the guards as a fixed unknown id', () => {
  const id = randomUUID();
  for (const [url, out] of [
    ['/api/v1/policies/settlement/%FF', '/api/v1/policies/settlement/invalid'],
    ['/api/v1/policies/settlement/%FF/approve', '/api/v1/policies/settlement/invalid/approve'],
    [
      '/API/V1/Policies/Settlement/%E0%A4%A/Reject/?x=1',
      '/API/V1/Policies/Settlement/invalid/Reject/?x=1',
    ],
    [
      'http://h/api/v1/policies/settlement/%FF/submit',
      'http://h/api/v1/policies/settlement/invalid/submit',
    ],
    [`/api/v1/policies/settlement/${id}/approve`, `/api/v1/policies/settlement/${id}/approve`],
    ['/api/v1/policies/settlement?page=%FF', '/api/v1/policies/settlement?page=%FF'],
  ])
    assert.equal(rewriteSettlementPolicyPath(url), out);
  // Wired in production order: the rewrite runs before the settlement reader and the routes.
  const chain: ((req: any, res: unknown, next: () => void) => void)[] = [];
  const app = { use: (...a: any[]) => chain.push(a.at(-1)), useBodyParser: () => undefined };
  applyBodyParsers(app as any, 1024);
  const names = chain.map((fn) => fn.name);
  const guard = names.indexOf('settlementPolicyPathGuard');
  assert.ok(guard >= 0 && guard < names.indexOf('settlementPolicyBodyParser'));
  const req = { url: '/api/v1/policies/settlement/%FF/approve' };
  chain[guard](req, {}, () => undefined);
  assert.equal(req.url, '/api/v1/policies/settlement/invalid/approve');
});

test('AC-SET-01-08 the database CHECK requires a non-NULL note on every REJECTED row', () => {
  const sql = readFileSync(
    resolve(
      __dirname,
      '../../../../prisma/migrations/20261204201500_feat_set_01_settlement_policy_review/migration.sql'
    ),
    'utf8'
  );
  // A NULL regex result passes a CHECK, so the branch must require the note explicitly.
  const rejected = sql.slice(sql.indexOf(`("status" = 'REJECTED'`));
  assert.match(rejected, /"review_note" IS NOT NULL/);
});
