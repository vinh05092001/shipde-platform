import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { AllocationReversalService } from '../bank-allocations/allocation-reversal.service';
import { BankAllocationsService } from '../bank-allocations/bank-allocations.service';
import { assertBatchPeriodOpen, lockBatchReference } from './closed-period-guard';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const CSI = '44444444-4444-4444-8444-444444444444';
const LINK = '66666666-6666-4666-8666-666666666666';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CORR = '77777777-7777-4777-8777-777777777777';
const actor = { merchantId: SHOP, userId: USER, sessionId: 's' };
const allocation = {
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'B-7',
  amount_vnd: 400,
};
const reason = { reason_code: 'WRONG_BATCH' as const, note: 'Sai lô' };
const link = {
  id: LINK,
  merchant_id: SHOP,
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'B-7',
  carrier_statement_import_id: CSI,
  amount_vnd: 400n,
  allocated_by: USER,
  created_at: new Date(0),
};

/**
 * One fake transaction for both allocation writers. `period` is the status of the settlement
 * period the batch was promoted into, or null when the reference was never promoted.
 */
function fake(opts: { period: string | null; same?: object; live?: boolean; reversed?: object }) {
  const calls = {
    sql: [] as string[],
    writes: [] as string[],
    guard: [] as unknown[][],
    refLocks: [] as unknown[][],
  };
  const tx = {
    productCapability: capabilities,
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + 86_400_000),
        last_active_at: new Date(),
      }),
    },
    user: { findFirst: async () => ({ role: 'OWNER', custom_role_id: null }) },
    carrierAccount: { findFirst: async () => ({ id: ACC }) },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      calls.sql.push(text.replace(/\s+/g, ' ').trim());
      if (text.includes('FOR SHARE OF p')) {
        calls.guard.push(values);
        return opts.period === null ? [] : [{ status: opts.period }];
      }
      if (text.includes('FOR NO KEY UPDATE OF l')) {
        const row = { transaction_id: 'FT1', amount_vnd: 1000n, direction: 'CREDIT' };
        return [{ ...row, status: 'VALID', is_duplicate: false, import_status: 'STAGED' }];
      }
      if (text.includes('AS command_locked')) return [{ command_locked: 1 }];
      if (text.includes('pg_advisory_xact_lock')) {
        calls.refLocks.push(values);
        return [{ locked: 1 }];
      }
      if (text.includes('carrier_statement_imports'))
        return [{ carrier_statement_import_id: CSI, net_vnd: 1000n }];
      if (text.includes('FROM bank_allocations') && text.includes('COALESCE'))
        return [{ line: 0n, batch: 0n }];
      if (text.includes('FROM bank_allocations')) return opts.live === false ? [] : [{ id: LINK }];
      throw new Error(`unexpected SQL ${text}`);
    },
    bankAllocationCommand: {
      findUnique: async () => null,
      create: async () => calls.writes.push('receipt'),
    },
    bankAllocation: {
      findFirst: async (args: { where: Record<string, unknown> }) =>
        'bank_line_id' in args.where ? (opts.same ?? null) : opts.live === false ? null : link,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.writes.push('allocation');
        return { id: LINK, created_at: new Date(0), ...data };
      },
      delete: async () => calls.writes.push('delete'),
      deleteMany: async () => {
        calls.writes.push('delete');
        return { count: 1 };
      },
    },
    bankAllocationReversal: {
      findFirst: async () => (opts.reversed ? { ...stored, ...opts.reversed } : null),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.writes.push('reversal');
        return { ...data, reversed_at: new Date(1000) };
      },
    },
    auditLog: { create: async () => calls.writes.push('audit') },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set<string>() }) };
  return {
    calls,
    allocate: () =>
      new BankAllocationsService(db as never, rbac as never).allocate(
        actor,
        allocation,
        'bank-allocation-test-key',
        CORR
      ),
    reverse: () =>
      new AllocationReversalService(db as never, rbac as never).reverse(actor, LINK, reason, CORR),
  };
}

const stored = {
  allocation_id: LINK,
  merchant_id: SHOP,
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'B-7',
  carrier_statement_import_id: CSI,
  amount_vnd: 400n,
  allocated_by: USER,
  allocated_at: new Date(0),
  reversed_by: USER,
  reversed_at: new Date(1000),
  ...reason,
};

async function closedConflict(run: () => Promise<unknown>) {
  await assert.rejects(run, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 409);
    assert.equal(err.code, 'PERIOD_CLOSED');
    return true;
  });
}

test('AC-BAT-03-05 a new allocation to a batch of a CLOSED period is 409 PERIOD_CLOSED, nothing written', async () => {
  const closed = fake({ period: 'CLOSED' });
  await closedConflict(closed.allocate);
  assert.deepEqual(closed.calls.writes, []);
  // D11: the guard is scoped to the shop, account and reference, and locked after the writer's locks.
  assert.deepEqual(closed.calls.guard, [[SHOP, ACC, 'B-7']]);
  const at = (needle: string) => closed.calls.sql.findIndex((s) => s.includes(needle));
  assert.ok(at('FOR NO KEY UPDATE OF l') < at('AS locked FROM'));
  assert.ok(at('AS locked FROM') < at('FOR SHARE OF p'));
  // An OPEN period and a reference never promoted both allocate.
  for (const period of ['OPEN', null]) {
    const open = fake({ period });
    assert.equal((await open.allocate()).created, true, String(period));
    assert.deepEqual(open.calls.writes, ['allocation', 'audit', 'receipt']);
  }
  // D12: an equivalent live link still answers while CLOSED and records only the new command receipt.
  const replay = fake({ period: 'CLOSED', same: link });
  const result = await replay.allocate();
  assert.equal(result.created, false);
  assert.equal(result.data.id, LINK);
  assert.deepEqual(replay.calls.writes, ['receipt']);
});

test('AC-BAT-03-06 reversing a link of a batch in a CLOSED period is 409, the link kept', async () => {
  const closed = fake({ period: 'CLOSED' });
  await closedConflict(closed.reverse);
  assert.deepEqual(closed.calls.writes, []);
  assert.deepEqual(closed.calls.guard, [[SHOP, ACC, 'B-7']]);
  const open = fake({ period: 'OPEN' });
  assert.equal((await open.reverse()).created, true);
  assert.deepEqual(open.calls.writes, ['reversal', 'delete', 'audit']);
  // D12: a completed reversal repeated with the same reason is answered from its stored row.
  const replay = fake({ period: 'CLOSED', live: false, reversed: {} });
  const result = await replay.reverse();
  assert.equal(result.created, false);
  assert.deepEqual(replay.calls.writes, []);
  assert.deepEqual(replay.calls.guard, []);
});

test('AC-BAT-03-05 the guard refuses any non-OPEN period and passes OPEN or no period', async () => {
  const tx = (rows: object[]) => ({ $queryRaw: async () => rows }) as never;
  await assertBatchPeriodOpen(tx([]), SHOP, ACC, 'B-7');
  await assertBatchPeriodOpen(tx([{ status: 'OPEN' }]), SHOP, ACC, 'B-7');
  await closedConflict(() => assertBatchPeriodOpen(tx([{ status: 'CLOSED' }]), SHOP, ACC, 'B-7'));
});

/** Records the SQL text and bound values of every statement, in order. */
function recordingTx(rows: object[]) {
  const sql: { text: string; values: unknown[] }[] = [];
  const tx = {
    productCapability: capabilities,
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      sql.push({ text: strings.join('?'), values });
      return strings.join('?').includes('pg_advisory_xact_lock') ? [{ locked: 1 }] : rows;
    },
  };
  return { sql, tx: tx as never };
}

test('D11 the guard takes the (shop, account, reference) lock before it looks for a batch', async () => {
  // The race: no batch yet, a promotion attaches the reference and a close follows. The empty lookup
  // locks no period row, so the reference lock is what makes the promotion wait for this writer.
  const { sql, tx } = recordingTx([]);
  await assertBatchPeriodOpen(tx, SHOP, ACC, 'B-7');
  assert.equal(sql.length, 2);
  assert.match(sql[0].text, /pg_advisory_xact_lock\(hashtextextended\(\?, 0\)\)/);
  assert.deepEqual(sql[0].values, [`bnk03:${SHOP}:${ACC}:B-7`]);
  assert.match(sql[1].text, /FOR SHARE OF p/);
  // D10: any settlement batch of the reference counts, promoted or registered by hand (no origin filter).
  assert.doesNotMatch(sql[1].text, /source_import_id/);
  // The same key the promotion and registration writers take through lockBatchReference.
  const other = recordingTx([]);
  await lockBatchReference(other.tx, SHOP, ACC, 'B-7');
  assert.deepEqual(other.sql, [sql[0]]);
});

test('D11 both money writers hold the reference lock when the guard reads the period', async () => {
  const key = [`bnk03:${SHOP}:${ACC}:B-7`];
  const alloc = fake({ period: 'OPEN' });
  await alloc.allocate();
  assert.ok(alloc.calls.refLocks.length > 0);
  for (const values of alloc.calls.refLocks) assert.deepEqual(values, key);
  const rev = fake({ period: 'OPEN' });
  await rev.reverse();
  assert.deepEqual(rev.calls.refLocks, [key]);
  const at = (needle: string) => rev.calls.sql.findIndex((s) => s.includes(needle));
  // Lock order: the link row, then the reference lock, then the period row.
  assert.ok(at('FROM bank_allocations') < at('pg_advisory'));
  assert.ok(at('pg_advisory') < at('FOR SHARE OF p'));
});
