import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { resolveFormDraftTtlMs, validateConfig } from '@shipde/config';
import type { PrismaService } from '../prisma/prisma.service';
import { DraftsPurge } from './drafts-purge';

const DAY_MS = 24 * 60 * 60 * 1000;
const env = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://localhost:5432/unit',
  S3_ACCESS_KEY: 'unit',
  S3_SECRET_KEY: 'unit',
};

function invalidLifetime(value: string) {
  assert.throws(
    () => validateConfig({ ...env, FORM_DRAFT_TTL_DAYS: value }),
    (err: { invalidFields: string[] }) =>
      err.invalidFields.some((field) => field.startsWith('FORM_DRAFT_TTL_DAYS'))
  );
}

/** A transaction double that returns the given batch counts and records each audit row. */
function fakeDb(counts: number[]) {
  const audits: { data: Record<string, unknown> }[] = [];
  const queries: unknown[][] = [];
  const tx = {
    $executeRaw: (...args: unknown[]) => {
      queries.push(args.slice(1));
      return Promise.resolve(counts.shift() ?? 0);
    },
    auditLog: { create: (row: { data: Record<string, unknown> }) => audits.push(row) },
  };
  const db = { $transaction: (run: (t: typeof tx) => unknown) => run(tx) };
  return { purge: new DraftsPurge(db as unknown as PrismaService), audits, queries };
}

test('AC-COM-08-11 the draft lifetime is validated configuration with a 7-day default', () => {
  assert.equal(validateConfig(env).FORM_DRAFT_TTL_DAYS, 7);
  assert.equal(validateConfig({ ...env, FORM_DRAFT_TTL_DAYS: '14' }).FORM_DRAFT_TTL_DAYS, 14);
  for (const value of ['', '0', '91', '7d', ' 7', '-1', '1.5']) invalidLifetime(value);
  assert.equal(resolveFormDraftTtlMs({ FORM_DRAFT_TTL_DAYS: 3 }), 3 * DAY_MS);
  assert.equal(resolveFormDraftTtlMs({}), 7 * DAY_MS);
  assert.equal(resolveFormDraftTtlMs({ FORM_DRAFT_TTL_DAYS: 0 }), 7 * DAY_MS);
});

test('AC-COM-08-11 the purge drains in bounded batches and audits counts only', async () => {
  const now = new Date('2026-12-10T00:00:00.000Z');
  const { purge, audits, queries } = fakeDb([2, 2, 1]);
  const outcome = await purge.run(now, { batchSize: 2, maxBatches: 10 });
  assert.equal(outcome.cleared, 5);
  assert.equal(outcome.batches, 3);
  assert.ok(queries.every((params) => params.includes(now.toISOString())));
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0].data.new_value, {
    run_id: outcome.runId,
    cleared: 5,
    batches: 3,
    batch_size: 2,
  });
  assert.equal(audits[0].data.merchant_id, null);
  assert.equal(audits[0].data.action, 'FORM_DRAFTS_PURGED');
  assert.equal(audits[0].data.reason, 'Draft lifetime elapsed');

  const capped = fakeDb([2, 2, 2, 2]);
  assert.equal((await capped.purge.run(now, { batchSize: 2, maxBatches: 2 })).cleared, 4);
  assert.equal(capped.queries.length, 2);

  const idle = fakeDb([0]);
  assert.equal((await idle.purge.run(now)).cleared, 0);
  assert.equal(idle.audits.length, 0);
});
