import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { rejectInput } from './claim-policy-review-input';
import { ClaimPolicyReviewService } from './claim-policy-review.service';
import type { PolicyActor } from './claim-policies.service';

const merchantId = randomUUID();
const reviewer = randomUUID();
const author = randomUUID();

type Recorded = { steps: string[]; isolation: unknown[]; audits: Record<string, any>[] };

function harness(status: string): { service: ClaimPolicyReviewService; rec: Recorded } {
  const rec: Recorded = { steps: [], isolation: [], audits: [] };
  const policyId = randomUUID();
  const row = {
    id: policyId,
    merchant_id: merchantId,
    carrier_code: 'GHN',
    claim_category: 'LOST',
    version: 1,
    status,
    trigger_event: 'DELIVERY_FAILED',
    deadline_days: 7,
    evidence_requirements: ['INVOICE'],
    source_reference: 'ref',
    effective_from: new Date('2026-01-01T00:00:00Z'),
    effective_to: null,
    created_by: author,
    created_at: new Date('2026-01-01T00:00:00Z'),
    submitted_by: status === 'DRAFT' ? null : author,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
  };
  const tx = {
    $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      if (sql.includes('FROM merchants')) {
        rec.steps.push(`merchant-lock:${sql.match(/FOR [A-Z ]+$/)?.[0]}`);
        return Promise.resolve([]);
      }
      if (sql.includes('WHERE id =')) {
        rec.steps.push('target-lock');
        return Promise.resolve([row]);
      }
      rec.steps.push('overlap-read');
      return Promise.resolve([{ ...row, id: randomUUID(), status: 'REJECTED' }]);
    },
    claimPolicyVersion: {
      updateMany: () => Promise.resolve({ count: 1 }),
      findFirstOrThrow: () => Promise.resolve({ ...row }),
    },
    auditLog: {
      create: ({ data }: { data: Record<string, any> }) => {
        rec.audits.push(data);
        return Promise.resolve(data);
      },
    },
  };
  const db = {
    $transaction: (fn: (t: typeof tx) => Promise<unknown>, opts: { isolationLevel?: unknown }) => {
      rec.isolation.push(opts?.isolationLevel);
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: () => {
      rec.steps.push('actor-lock');
      return Promise.resolve({ actorSnapshot: {}, effectivePerms: [], permSet: new Set() });
    },
  };
  return { service: new ClaimPolicyReviewService(db as any, rbac as any), rec };
}

const actor = { userId: reviewer, merchantId } as PolicyActor;

test('AC-CLP-01-14 approval reads overlaps per statement after the shop-row lock (READ COMMITTED, lock first)', async () => {
  const { service, rec } = harness('PENDING_REVIEW');
  await service.approve(actor, randomUUID(), randomUUID());
  // A RepeatableRead snapshot taken before the shop lock would hide a version created, submitted
  // and approved while this transaction waited; READ COMMITTED gives the overlap read a fresh one.
  assert.deepEqual(rec.isolation, ['ReadCommitted']);
  assert.deepEqual(rec.steps, [
    'merchant-lock:FOR NO KEY UPDATE',
    'actor-lock',
    'target-lock',
    'overlap-read',
  ]);
});

test('AC-CLP-01-12..15 transition audit rows keep a UUID correlation id and drop client free text', async () => {
  const cases: Array<[string, (s: ClaimPolicyReviewService, c: string) => Promise<unknown>]> = [
    ['DRAFT', (s, c) => s.submit({ ...actor, userId: author }, randomUUID(), c)],
    ['PENDING_REVIEW', (s, c) => s.approve(actor, randomUUID(), c)],
    ['PENDING_REVIEW', (s, c) => s.reject(actor, randomUUID(), 'Thiếu chứng từ', c)],
  ];
  for (const [status, run] of cases) {
    const { service, rec } = harness(status);
    const uuid = randomUUID();
    await run(service, '0912345678');
    await run(service, uuid);
    const [phone, server] = rec.audits;
    assert.equal(phone.new_value.correlation_id, null);
    assert.equal(phone.reason, null);
    assert.doesNotMatch(JSON.stringify(phone), /0912345678/);
    assert.equal(server.new_value.correlation_id, uuid);
    assert.equal(server.reason, `correlation_id:${uuid}`);
  }
});

test('AC-CLP-01-11 wire maxLength admits decomposed reasons that are <= 500 code points after NFC', () => {
  const yaml = readFileSync(
    resolve(__dirname, '../../../../docs/product-spec/contracts/openapi.yaml'),
    'utf8'
  );
  const block = yaml.slice(yaml.indexOf('    ClaimPolicyRejectInput:'));
  const reason = block.slice(0, block.indexOf('    ClaimPolicyInput:'));
  const wireMax = Number(reason.match(/maxLength: (\d+)/)?.[1]);
  assert.equal(wireMax, 2000);
  assert.match(reason, /500 Unicode code points after NFC/);

  // 500 Hangul syllables sent as conjoining jamo: 1500 code points on the wire, 500 after NFC.
  const jamo = '각'.repeat(500);
  assert.equal([...jamo].length, 1500);
  assert.ok([...jamo].length <= wireMax);
  assert.equal([...rejectInput({ reason: jamo }).reason].length, 500);
});
