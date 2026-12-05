import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { AttachmentRetention } from './attachment-retention';
import type { DueAttachment, DueIntent } from './retention-claims';

const CLAIMED = new Date('2026-12-10T00:00:00.000Z');
const M = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const expired = (n: number): DueAttachment => ({
  id: id(n),
  merchant_id: M,
  storage_key: `merchants/${M}/attachments/${id(n)}/a.png`,
  storage_bucket: 'evidence',
  expires_at: new Date('2026-12-01T00:00:00.000Z'),
  claimed_at: CLAIMED,
});
const intent = (n: number): DueIntent => {
  const { expires_at: _e, claimed_at: _c, ...rest } = expired(n);
  return { ...rest, attempts: 1 };
};

/**
 * In-memory doubles: claims are served from queues, settles succeed unless their id is listed,
 * deletes fail for listed keys. Every SQL statement and its values are recorded.
 */
function harness(opts: {
  expired?: DueAttachment[][];
  intents?: DueIntent[][];
  failDelete?: string[];
  superseded?: string[];
  owned?: string[];
}) {
  const sql: { text: string; values: unknown[] }[] = [];
  const audits: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  const expiredQ = [...(opts.expired ?? [])];
  const intentQ = [...(opts.intents ?? [])];
  const tx = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      sql.push({ text, values });
      if (text.includes("SET status = 'PURGING'")) return Promise.resolve(expiredQ.shift() ?? []);
      if (text.includes('attempts = c.attempts + 1')) return Promise.resolve(intentQ.shift() ?? []);
      const owner = (opts.owned ?? []).includes(values[2] as string);
      return Promise.resolve(owner ? [{ id: 'owner' }] : []);
    },
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      sql.push({ text: strings.join('?'), values });
      return Promise.resolve((opts.superseded ?? []).includes(values[0] as string) ? 0 : 1);
    },
    auditLog: {
      create: ({ data }: { data: Record<string, unknown> }) => Promise.resolve(audits.push(data)),
    },
  };
  const db = { ...tx, $transaction: (run: (t: typeof tx) => unknown) => run(tx) };
  const storage = {
    discardObject: (path: string) => {
      if ((opts.failDelete ?? []).some((key) => path.endsWith(key))) return Promise.resolve(false);
      deleted.push(path);
      return Promise.resolve(true);
    },
  };
  const job = new AttachmentRetention(
    db as unknown as PrismaService,
    storage as unknown as StorageService
  );
  return { job, sql, audits, deleted };
}

test('AC-COM-06-19 expired attachments are purged with truthful per-row results', async () => {
  const [a, b, c] = [expired(1), expired(2), expired(3)];
  const { job, sql, audits, deleted } = harness({
    expired: [[a, b, c]],
    failDelete: [b.storage_key],
    superseded: [c.id],
  });
  const report = await job.run({ limits: { batchSize: 10, maxBatches: 3 } });
  assert.deepEqual(report.succeeded_ids, [a.id]);
  assert.deepEqual(report.failed_ids, [b.id]);
  assert.deepEqual(
    report.results.map((r) => [r.id, r.kind, r.outcome, r.error_code]),
    [
      [a.id, 'RETENTION', 'DELETED', null],
      [b.id, 'RETENTION', 'FAILED', 'STORAGE_UNAVAILABLE'],
      [c.id, 'RETENTION', 'SUPERSEDED', null],
    ]
  );
  assert.deepEqual(deleted, [`s3://evidence/${a.storage_key}`, `s3://evidence/${c.storage_key}`]);
  // Only expired rows are claimed, judged and stamped by the database clock, never this process's.
  const claim = sql.find((q) => q.text.includes("SET status = 'PURGING'"))!;
  assert.match(claim.text, /status = 'ACTIVE' AND expires_at <= statement_timestamp\(\)/);
  assert.match(claim.text, /updated_at = date_trunc\('milliseconds', clock_timestamp\(\)\)/);
  assert.ok(!claim.values.some((v) => v instanceof Date || typeof v === 'string'));
});

test('AC-COM-06-19 each batch is fenced by its own claim instant, not the run start (D-A4.3)', async () => {
  const late = new Date(CLAIMED.getTime() + 31 * 60 * 1000);
  const first = expired(1);
  const second = { ...expired(2), claimed_at: late };
  const { job, sql } = harness({ expired: [[first], [second]] });
  await job.run({ limits: { batchSize: 1, maxBatches: 3 } });
  const settles = sql.filter((q) => q.text.includes("SET status = 'DELETED'"));
  assert.deepEqual(
    settles.map((q) => [q.values[0], q.values[2]]),
    [
      [first.id, CLAIMED.toISOString()],
      [second.id, late.toISOString()],
    ]
  );
});

test('D-A4.5 both claims join the locked rows back on id and merchant_id', async () => {
  const { job, sql } = harness({ expired: [[expired(1)]], intents: [[intent(2)]] });
  await job.run();
  const purge = sql.find((q) => q.text.includes("SET status = 'PURGING'"))!;
  const orphan = sql.find((q) => q.text.includes('attempts = c.attempts + 1'))!;
  assert.match(purge.text, /WHERE a\.id = due\.id AND a\.merchant_id = due\.merchant_id/);
  assert.match(orphan.text, /WHERE c\.id = due\.id AND c\.merchant_id = due\.merchant_id/);
  for (const q of sql.filter((q) => /^\s*(WITH|UPDATE)/.test(q.text)))
    assert.match(q.text, /merchant_id/, q.text);
});

test('AC-COM-06-25 a merchant-scoped run claims only that merchant (test isolation)', async () => {
  const { job, sql } = harness({});
  await job.run({ merchantId: M });
  const claims = sql.filter((q) => /^\s*WITH due/.test(q.text));
  assert.equal(claims.length, 2);
  for (const q of claims) {
    assert.match(q.text, /\?::uuid IS NULL OR merchant_id = \?::uuid/);
    assert.ok(q.values.includes(M));
  }
  const { job: all, sql: unscoped } = harness({});
  await all.run();
  for (const q of unscoped.filter((q) => /^\s*WITH due/.test(q.text)))
    assert.ok(q.values.includes(null));
});

test('AC-COM-06-22 a retention deletion writes one masked system audit row per deleted row', async () => {
  const a = expired(1);
  const { job, audits } = harness({
    expired: [[a, expired(2)]],
    failDelete: [expired(2).storage_key],
  });
  const report = await job.run();
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0], {
    merchant_id: M,
    user_id: null,
    actor: 'SYSTEM',
    action: 'ATTACHMENT_DELETED',
    entity_type: 'ATTACHMENT',
    entity_id: a.id,
    reason: 'Attachment retention period elapsed',
    new_value: {
      status: 'DELETED',
      cause: 'RETENTION_EXPIRED',
      expires_at: '2026-12-01T00:00:00.000Z',
      run_id: report.run_id,
    },
  });
  assert.doesNotMatch(JSON.stringify(audits), /a\.png|merchants\//);
});

test('AC-COM-06-24 abandoned and rolled-back upload intents are reconciled, never an owned object', async () => {
  const [free, owned, stuck, raced] = [intent(4), intent(5), intent(6), intent(7)];
  const { job, sql, deleted } = harness({
    intents: [[free, owned, stuck, raced]],
    owned: [owned.storage_key],
    failDelete: [stuck.storage_key],
    superseded: [raced.id],
  });
  const report = await job.run();
  assert.deepEqual(
    report.results.map((r) => [r.id, r.kind, r.outcome, r.error_code]),
    [
      [free.id, 'ORPHAN', 'DELETED', null],
      [owned.id, 'ORPHAN', 'KEPT', null],
      [stuck.id, 'ORPHAN', 'FAILED', 'STORAGE_UNAVAILABLE'],
      [raced.id, 'ORPHAN', 'SUPERSEDED', null],
    ]
  );
  assert.deepEqual(report.succeeded_ids, [free.id, owned.id]);
  assert.deepEqual(report.failed_ids, [stuck.id]);
  assert.ok(!deleted.some((path) => path.endsWith(owned.storage_key)));
  const claim = sql.find((q) => q.text.includes('attempts = c.attempts + 1'))!;
  assert.match(claim.text, /status = 'PENDING'\s+AND created_at <= statement_timestamp\(\) - /);
  assert.match(claim.text, /updated_at = clock_timestamp\(\)/);
  assert.match(claim.text, /COALESCE\(c\.error_code, 'UPLOAD_FAILED'\)/);
  assert.deepEqual(claim.values.slice(0, 2), [60 * 60 * 1000, 10 * 60 * 1000]);
  const closes = sql.filter((q) => q.text.includes("SET status = 'DONE'"));
  assert.deepEqual(
    closes.map((q) => [q.values[0], q.values[2]]),
    [
      [free.id, 1],
      [owned.id, 1],
      [raced.id, 1],
    ]
  );
});

test('AC-COM-06-19 a run drains in bounded batches and stops at a short batch', async () => {
  const { job, sql } = harness({
    expired: [
      [expired(1), expired(2)],
      [expired(3), expired(4)],
      [expired(5), expired(6)],
    ],
    intents: [[intent(7)]],
  });
  const report = await job.run({ limits: { batchSize: 2, maxBatches: 2 } });
  assert.equal(report.succeeded_ids.length, 5);
  assert.equal(sql.filter((q) => q.text.includes("SET status = 'PURGING'")).length, 2);
  assert.equal(sql.filter((q) => q.text.includes('attempts = c.attempts + 1')).length, 1);
});
