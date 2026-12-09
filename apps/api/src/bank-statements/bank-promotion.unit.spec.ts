import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { BankPromotionController } from './bank-promotion.controller';
import {
  registerBankPromotionRouteGuard,
  rewritePromotionPath,
} from './bank-promotion-route-guard';
import { BankPromotionService } from './bank-promotion.service';
import type { BankActor } from './bank-statements.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const IMPORT = '33333333-3333-4333-8333-333333333333';
const MERCHANT = '66666666-6666-4666-8666-666666666666';
const USER = '77777777-7777-4777-8777-777777777777';
const RAW = '88888888-8888-4888-8888-888888888888';
const SHA = 'a'.repeat(64);
const actor = { merchantId: MERCHANT, userId: USER } as BankActor;

type Call = { op: string; args: unknown };
type Fake = {
  status?: string | null;
  done?: boolean;
  plan?: { credit: number; debit: number; held: number };
  inserted?: number;
  raw?: string | null;
  uniqueViolation?: boolean;
};

function fakeService(opts: Fake) {
  const calls: Call[] = [];
  const plan = opts.plan ?? { credit: 1, debit: 1, held: 0 };
  const stored = {
    id: 'p1',
    merchant_id: MERCHANT,
    import_id: IMPORT,
    raw_source_file_id: null,
    transaction_count: 1,
    credit_transaction_count: 1,
    debit_transaction_count: 0,
    duplicate_line_count: 0,
    promoted_by: USER,
    promoted_at: new Date('2026-12-01T00:00:00.000Z'),
  };
  const tx = {
    productCapability: capabilities,
    $queryRaw: async (sql: TemplateStringsArray) => {
      const text = sql.join('?');
      if (text.includes('FOR NO KEY UPDATE')) return void calls.push({ op: 'lock', args: null });
      calls.push({ op: 'plan', args: text });
      return [plan];
    },
    $executeRaw: async (sql: TemplateStringsArray) => {
      calls.push({ op: 'insert', args: sql.join('?') });
      if (opts.uniqueViolation) {
        throw new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'x',
        });
      }
      return opts.inserted ?? plan.credit + plan.debit;
    },
    bankStatementImport: {
      findFirst: async (args: unknown) => {
        calls.push({ op: 'import', args });
        return opts.status === null
          ? null
          : {
              id: IMPORT,
              revision: 3,
              status: opts.status ?? 'STAGED',
              file_sha256: SHA,
              duplicate_line_count: 1,
            };
      },
    },
    bankStatementPromotion: {
      findFirst: async () => (opts.done ? stored : null),
      create: async (args: { data: Record<string, unknown> }) => {
        calls.push({ op: 'promotion', args });
        return { id: 'p2', ...args.data };
      },
    },
    rawSourceFile: {
      findFirst: async (args: unknown) => {
        calls.push({ op: 'raw', args });
        return opts.raw === undefined ? { id: RAW } : opts.raw && { id: opts.raw };
      },
    },
    auditLog: { create: async (args: unknown) => void calls.push({ op: 'audit', args }) },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown, options?: unknown) => {
      calls.push({ op: 'transaction', args: options });
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => void calls.push({ op: 'authorize', args: null }),
  };
  return { service: new BankPromotionService(db as never, rbac as never), calls };
}

const writes = (calls: Call[]) =>
  calls.filter((c) => ['promotion', 'insert', 'audit'].includes(c.op)).map((c) => c.op);
const refused = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

test('AC-IMP-05-13 a STAGED import becomes bank transactions with one masked audit row', async () => {
  const { service, calls } = fakeService({ plan: { credit: 2, debit: 1, held: 0 } });
  const result = await service.promote(actor, IMPORT.toUpperCase(), 'FT1 GHN-BATCH-7');
  assert.equal(result.created, true);
  assert.deepEqual(
    { ...result.data, promoted_at: typeof result.data.promoted_at },
    {
      import_id: IMPORT,
      revision: 3,
      raw_source_file_id: RAW,
      transaction_count: 3,
      credit_transaction_count: 2,
      debit_transaction_count: 1,
      duplicate_line_count: 1,
      promoted_by: USER,
      promoted_at: 'string',
    }
  );
  // D18: shop lock, then the grant, then the tenant-bound import, all in READ COMMITTED.
  assert.deepEqual(calls.map((c) => c.op).slice(0, 4), [
    'transaction',
    'lock',
    'authorize',
    'import',
  ]);
  assert.equal((calls[0].args as { isolationLevel: string }).isolationLevel, 'ReadCommitted');
  assert.deepEqual((calls[3].args as { where: unknown }).where, {
    id: IMPORT,
    merchant_id: MERCHANT,
  });
  // D19: duplicates and error lines never become transactions; the copy stays in the shop.
  const insert = calls.find((c) => c.op === 'insert')!.args as string;
  for (const clause of ["l.status <> 'ERROR'", 'NOT l.is_duplicate', 'l.merchant_id = ?::uuid']) {
    assert.ok(insert.includes(clause), clause);
  }
  // D21: the raw file is found by checksum and type in the shop, never named by the client.
  assert.deepEqual((calls.find((c) => c.op === 'raw')!.args as { where: unknown }).where, {
    merchant_id: MERCHANT,
    source_type: 'BANK_STATEMENT',
    sha256: SHA,
  });
  assert.deepEqual(writes(calls), ['promotion', 'insert', 'audit']);
  const audit = JSON.stringify(calls.find((c) => c.op === 'audit')!.args);
  for (const secret of ['FT1', 'GHN-BATCH-7', 'amount', 'file_name']) {
    assert.ok(!audit.includes(secret), `audit must not carry ${secret}`);
  }
  assert.ok(audit.includes('bank_statement_import.promoted'));
});

test('AC-IMP-05-14 a replay answers the stored promotion with 200 and writes nothing', async () => {
  const { service, calls } = fakeService({ done: true });
  const result = await service.promote(actor, IMPORT, 'c');
  assert.equal(result.created, false);
  assert.equal(result.data.transaction_count, 1);
  assert.equal(result.data.promoted_at, '2026-12-01T00:00:00.000Z');
  assert.deepEqual(writes(calls), []);
});

test('AC-IMP-05-15 a BLOCKED import or an already promoted transaction writes nothing', async () => {
  const blocked = fakeService({ status: 'BLOCKED' });
  await assert.rejects(
    blocked.service.promote(actor, IMPORT, 'c'),
    refused(409, 'IMPORT_NOT_STAGED')
  );
  assert.deepEqual(writes(blocked.calls), []);
  const held = fakeService({ plan: { credit: 2, debit: 0, held: 1 } });
  await assert.rejects(
    held.service.promote(actor, IMPORT, 'c'),
    refused(409, 'TRANSACTION_ALREADY_PROMOTED')
  );
  assert.deepEqual(writes(held.calls), []);
  // D20: a residual unique collision is a retryable 409; a count mismatch is never a success.
  const race = fakeService({ uniqueViolation: true });
  await assert.rejects(race.service.promote(actor, IMPORT, 'c'), (e) => {
    return refused(409, 'CONFLICT')(e) && (e as CanonicalApiException).retryable;
  });
  const mismatch = fakeService({ inserted: 1 });
  await assert.rejects(mismatch.service.promote(actor, IMPORT, 'c'), /count mismatch/);
  assert.ok(!mismatch.calls.some((c) => c.op === 'audit'));
});

test('AC-IMP-05-16 malformed and unknown ids are the same 404 after authorization', async () => {
  const malformed = fakeService({});
  await assert.rejects(
    malformed.service.promote(actor, 'invalid', 'c'),
    refused(404, 'RESOURCE_NOT_FOUND')
  );
  assert.deepEqual(
    malformed.calls.map((c) => c.op),
    ['transaction', 'lock', 'authorize']
  );
  const unknown = fakeService({ status: null });
  await assert.rejects(
    unknown.service.promote(actor, IMPORT, 'c'),
    refused(404, 'RESOURCE_NOT_FOUND')
  );
  assert.deepEqual(writes(unknown.calls), []);
});

test('AC-IMP-05-16 a shopless session is 403 before the service runs', async () => {
  let ran = false;
  const controller = new BankPromotionController({ promote: async () => (ran = true) } as never);
  const req = { actorContext: { userId: USER } } as never;
  await assert.rejects(controller.promote(req, IMPORT, {} as never), refused(403, 'FORBIDDEN'));
  assert.equal(ran, false);
});

test('AC-IMP-05-16 the route guard rewrites an undecodable id and refuses any body unread', () => {
  const base = '/api/v1/bank-statements/imports';
  assert.equal(rewritePromotionPath(`${base}/%FF/promotion`), `${base}/invalid/promotion`);
  assert.equal(
    rewritePromotionPath(`http://h${base}/%E0/promotion/?x=1`),
    `http://h${base}/invalid/promotion/?x=1`
  );
  assert.equal(rewritePromotionPath(`${base}/%FF/exact-matches`), `${base}/%FF/exact-matches`);
  let handler: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerBankPromotionRouteGuard({ use: (fn: typeof handler) => (handler = fn) });
  let read = false;
  const req = {
    method: 'POST',
    url: `${base}/${IMPORT}/promotion`,
    headers: { 'transfer-encoding': 'chunked' },
    resume: () => (read = true),
  };
  const sent: { status?: number; body?: string } = {};
  const res = { writeHead: (s: number) => (sent.status = s), end: (b: string) => (sent.body = b) };
  let passed = false;
  handler(req, res, () => (passed = true));
  assert.equal(passed, false);
  assert.equal(read, true, 'the body is drained, never parsed');
  assert.equal(sent.status, 400);
  const body = JSON.parse(sent.body!);
  assert.deepEqual(body.error.fields, [
    { field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' },
  ]);
  assert.equal(typeof body.meta.correlation_id, 'string');
  const zero = { method: 'POST', url: req.url, headers: { 'content-length': '00' } };
  handler(zero, res, () => (passed = true));
  assert.equal(passed, true);
  assert.equal((zero.headers as Record<string, unknown>)['content-length'], undefined);
});

test('FEAT-ADM-06 a shop without COD_BANK_RECONCILIATION cannot promote; nothing is written', async () => {
  capabilities.disable('COD_BANK_RECONCILIATION');
  try {
    const f = fakeService({});
    await assert.rejects(
      f.service.promote({ ...actor }, IMPORT, 'c'),
      refused(403, 'CAPABILITY_DISABLED')
    );
    assert.deepEqual(writes(f.calls), []);
    assert.deepEqual(
      f.calls.map((c) => c.op),
      ['transaction', 'lock', 'authorize']
    );
  } finally {
    capabilities.reset();
  }
});
