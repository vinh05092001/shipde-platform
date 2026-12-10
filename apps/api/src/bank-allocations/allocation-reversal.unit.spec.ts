import 'reflect-metadata';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import type { PrismaService } from '../prisma/prisma.service';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';
import type { RbacService } from '../rbac/rbac.service';
import { registerAllocationBodyParser } from './allocation-body-parser';
import { reversalInput, type ReversalInput } from './allocation-reversal-input';
import { AllocationReversalService, REVERSE_PERMISSIONS } from './allocation-reversal.service';
import { BankAllocationsController } from './bank-allocations.controller';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CSI = '44444444-4444-4444-8444-444444444444';
const LINK = '66666666-6666-4666-8666-666666666666';
const CORR = '77777777-7777-4777-8777-777777777777';
const actor = { merchantId: SHOP, userId: USER, sessionId: 's' };
const input: ReversalInput = { reason_code: 'WRONG_BATCH', note: 'Nhầm bảng kê GHN-B-7' };

const link = {
  id: LINK,
  merchant_id: SHOP,
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'GHN-B-7',
  carrier_statement_import_id: CSI,
  amount_vnd: 400_000n,
  allocated_by: USER,
  created_at: new Date(0),
};
const stored = {
  allocation_id: LINK,
  merchant_id: SHOP,
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'GHN-B-7',
  carrier_statement_import_id: CSI,
  amount_vnd: 400_000n,
  allocated_by: USER,
  allocated_at: new Date(0),
  reversed_by: USER,
  reversed_at: new Date(1000),
  ...input,
};

function fakeDb(opts: {
  permissions?: string[];
  session?: object | null;
  link?: object | null;
  reversal?: object | null;
  account?: boolean;
  deleteCount?: number;
}) {
  const calls = {
    steps: [] as string[],
    created: [] as Array<Record<string, unknown>>,
    deleted: [] as unknown[],
    audits: [] as Array<Record<string, any>>,
  };
  const tx = {
    productCapability: capabilities,
    deviceSession: {
      findFirst: async () =>
        opts.session !== undefined
          ? opts.session
          : {
              status: 'ACTIVE',
              is_revoked: false,
              revoked_at: null,
              expires_at: new Date(Date.now() + 86_400_000),
              last_active_at: new Date(),
            },
    },
    user: {
      findFirst: async () => ({
        role: 'FINANCE',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: [ACC],
      }),
    },
    carrierAccount: { findFirst: async () => (opts.account === false ? null : { id: ACC }) },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      // FEAT-BAT-03 D11: the (shop, account, reference) lock the guard shares with promotion.
      if (text.includes('pg_advisory_xact_lock')) {
        calls.steps.push('reference');
        return [{ locked: 1 }];
      }
      // FEAT-BAT-03 A2: the batch's period, here never promoted into one.
      if (text.includes('FOR SHARE OF p')) {
        calls.steps.push('period');
        return [];
      }
      assert.match(text, /FOR UPDATE/);
      assert.match(text, /merchant_id = \?::uuid/);
      calls.steps.push('lock');
      return opts.link === null ? [] : [{ id: LINK }];
    },
    bankAllocation: {
      findFirst: async () => (opts.link === null ? null : { ...link, ...opts.link }),
      deleteMany: async (args: unknown) => {
        calls.steps.push('delete');
        calls.deleted.push(args);
        return { count: opts.deleteCount ?? 1 };
      },
    },
    bankAllocationReversal: {
      findFirst: async () => (opts.reversal ? { ...stored, ...opts.reversal } : null),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.steps.push('copy');
        calls.created.push(data);
        return { ...data, reversed_at: new Date(1000) };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, any> }) => calls.audits.push(data),
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, _a: unknown, perms: string[]) => {
      calls.steps.push('authorize');
      const held = new Set(opts.permissions ?? REVERSE_PERMISSIONS);
      if (!perms.every((p) => held.has(p))) throw new CanonicalApiException(403, 'FORBIDDEN', 'no');
    },
  };
  const service = new AllocationReversalService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls };
}

const run = (db: ReturnType<typeof fakeDb>, over: Partial<ReversalInput> = {}) =>
  db.service.reverse(actor, LINK, { ...input, ...over }, CORR);

test('a zero-row scoped reversal delete returns the existing not-found error without audit', async () => {
  const missed = fakeDb({ deleteCount: 0 });
  const absent = fakeDb({ link: null, reversal: null });
  const result = async (p: Promise<unknown>) =>
    p.then(
      () => assert.fail('expected 404'),
      (err: CanonicalApiException) => ({ status: err.getStatus(), body: err.getResponse() })
    );
  const expected = await result(run(absent));
  assert.equal(expected.status, 404);
  assert.deepEqual(await result(run(missed)), expected);
  assert.deepEqual(missed.calls.deleted, [{ where: { id: LINK, merchant_id: SHOP } }]);
  assert.deepEqual(missed.calls.audits, []);
});

async function rejectsWith(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-BNK-03-09 a Finance approver reverses a link: copied, deleted, audited without the note', async () => {
  const db = fakeDb({});
  const result = await run(db);
  assert.equal(result.created, true);
  assert.deepEqual(db.calls.steps, ['authorize', 'lock', 'reference', 'period', 'copy', 'delete']);
  assert.deepEqual(db.calls.created, [
    {
      allocation_id: LINK,
      merchant_id: SHOP,
      bank_line_id: LINE,
      carrier_account_id: ACC,
      batch_ref: 'GHN-B-7',
      carrier_statement_import_id: CSI,
      amount_vnd: 400_000n,
      allocated_by: USER,
      allocated_at: new Date(0),
      reversed_by: USER,
      reason_code: 'WRONG_BATCH',
      note: input.note,
    },
  ]);
  assert.deepEqual(db.calls.deleted, [{ where: { id: LINK, merchant_id: SHOP } }]);
  assert.equal(result.data.amount_vnd, 400_000);
  assert.equal(result.data.reversed_at, new Date(1000).toISOString());
  const [audit] = db.calls.audits;
  assert.equal(audit.action, 'bank_allocation.reversed');
  assert.equal(audit.entity_id, LINK);
  assert.equal(audit.old_value.amount_vnd, 400_000);
  assert.deepEqual(audit.new_value, { reversed: true, reason_code: 'WRONG_BATCH' });
  assert.equal(audit.reason, `correlation_id:${CORR}`);
  assert.doesNotMatch(JSON.stringify(audit), /Nhầm|GHN-B-7/);
});

test('AC-BNK-03-10 a repeated reversal is a replay; another reason conflicts; a lost race is retryable', async () => {
  // The link is gone (reversed by the request this one waited for): the stored reversal answers.
  const replay = fakeDb({ link: null, reversal: {} });
  const result = await run(replay);
  assert.equal(result.created, false);
  assert.equal(result.data.allocation_id, LINK);
  assert.deepEqual(replay.calls.steps, ['authorize', 'lock']);
  assert.deepEqual(replay.calls.audits, []);
  await rejectsWith(
    run(fakeDb({ link: null, reversal: {} }), { reason_code: 'DUPLICATE' }),
    409,
    'ALLOCATION_REVERSED'
  );
  await rejectsWith(
    run(fakeDb({ link: null, reversal: {} }), { note: 'khác' }),
    409,
    'ALLOCATION_REVERSED'
  );
  const { Prisma } = await import('@prisma/client');
  const raced = fakeDb({});
  (raced.service as any).db.$transaction = async () => {
    throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
  };
  await assert.rejects(
    run(raced),
    (e: any) => e instanceof CanonicalApiException && e.code === 'CONFLICT' && e.retryable === true
  );
});

function pendingRequest(text: string, url: string) {
  const req = Object.assign(new PassThrough(), {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
  }) as unknown as BankBodyRequest;
  (req as unknown as PassThrough).end(text);
  return req;
}

test('AC-BNK-03-11 reversal refusals: grants, session, scope, strict body, read after the shop check', async () => {
  // D12: both grants; an Accountant (allocate only) is refused by the route and in the transaction.
  const required = Reflect.getMetadata(
    PERMISSIONS_KEY,
    BankAllocationsController.prototype.reverse
  );
  assert.deepEqual(required, [
    'reconciliation:allocate_bank_receipt',
    'reconciliation:approve_rate_policy',
  ]);
  const accountant = fakeDb({ permissions: ['reconciliation:allocate_bank_receipt'] });
  await rejectsWith(run(accountant), 403, 'FORBIDDEN');
  const old = new Date(Date.now() - 31 * 86_400_000);
  const inactive = fakeDb({
    session: {
      status: 'ACTIVE',
      is_revoked: false,
      revoked_at: null,
      expires_at: new Date(Date.now() + 1e9),
      last_active_at: old,
    },
  });
  await assert.rejects(
    run(inactive),
    (e: any) => e.code === 'SESSION_INVALID' && e.next_action === 'LOGIN'
  );

  // D14: foreign or unknown, out-of-scope live link, out-of-scope reversed link: one identical 404.
  const body404 = async (db: ReturnType<typeof fakeDb>) => {
    const err = await run(db).then(
      () => assert.fail('expected 404'),
      (e: unknown) => e as CanonicalApiException
    );
    return JSON.stringify({ status: err.getStatus(), body: err.getResponse(), fields: err.fields });
  };
  const unknown = await body404(fakeDb({ link: null, reversal: null }));
  assert.match(unknown, /allocation_id/);
  const outside = fakeDb({ account: false });
  assert.equal(await body404(outside), unknown);
  assert.deepEqual(outside.calls.created, []);
  assert.deepEqual(outside.calls.deleted, []);
  assert.equal(await body404(fakeDb({ link: null, reversal: {}, account: false })), unknown);

  // D15: strict body; errors name the field, never the value.
  const codes = (body: unknown) => {
    try {
      reversalInput(body);
    } catch (err) {
      assert.doesNotMatch(JSON.stringify(err), /SECRET/);
      return (err as CanonicalApiException).fields?.map((f) => `${f.field}:${f.code}`);
    }
    return 'ok';
  };
  assert.equal(codes({ reason_code: 'OTHER', note: 'Café' }), 'ok');
  assert.equal(reversalInput({ reason_code: 'OTHER', note: 'Café' }).note, 'Café');
  assert.deepEqual(codes({}), ['reason_code:REQUIRED', 'note:REQUIRED']);
  assert.deepEqual(codes({ reason_code: 'SECRET', note: '   ' }), [
    'reason_code:INVALID_VALUE',
    'note:REQUIRED',
  ]);
  assert.deepEqual(codes({ ...input, note: 'SECRET\u0007' }), ['note:INVALID_VALUE']);
  assert.deepEqual(codes({ ...input, note: 'x'.repeat(501) }), ['note:INVALID_VALUE']);
  assert.equal(codes({ ...input, note: 'ạ'.repeat(500) }), 'ok');
  assert.deepEqual(codes({ ...input, amount_vnd: 1 }), ['body:UNKNOWN_FIELD']);
  assert.deepEqual(codes([input]), ['body:INVALID_TYPE']);

  // The reversal body is set aside unread; a shopless session is 403 and a bad id 404 before it
  // is read; with a shop and a valid id, malformed JSON is 400 and an oversized body 413.
  let reader: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerAllocationBodyParser({ use: (fn: typeof reader) => (reader = fn) });
  const controller = new BankAllocationsController(
    {} as never,
    {} as never,
    { reverse: () => assert.fail('never reversed') } as never
  );
  const url = `/api/v1/bank-allocations/${LINK}/reverse`;
  const status = (code: number) => (e: unknown) =>
    e instanceof CanonicalApiException && e.getStatus() === code;
  for (const [ctx, id, code] of [
    [{ userId: USER }, LINK, 403],
    [{ userId: USER, merchantId: SHOP }, 'not-a-uuid', 404],
  ] as const) {
    const req = pendingRequest('{not json', url);
    reader(req, {}, () => undefined);
    assert.equal(req.readableFlowing, null);
    await assert.rejects(
      controller.reverse(Object.assign(req, { actorContext: ctx }) as never, {} as never, id),
      status(code)
    );
    assert.equal(req.readableFlowing, null, 'still unread');
  }
  for (const [text, code] of [
    ['{not json', 400],
    [`{"note":"${'a'.repeat(5_000)}"}`, 413],
  ] as const) {
    const req = pendingRequest(text, url);
    reader(req, {}, () => undefined);
    const shop = { actorContext: { userId: USER, merchantId: SHOP } };
    await assert.rejects(
      controller.reverse(Object.assign(req, shop) as never, {} as never, LINK),
      status(code)
    );
  }
  // Other methods and paths are left to the global parser.
  const get = Object.assign(pendingRequest('{}', url), { method: 'GET' });
  let nexted = false;
  reader(get, {}, () => (nexted = true));
  assert.equal(nexted, true);
  assert.equal(get.headers['content-length'], '2');
});

test('FEAT-ADM-06 a shop without COD_BANK_RECONCILIATION is refused before any write', async () => {
  capabilities.disable('COD_BANK_RECONCILIATION');
  try {
    const db = fakeDb({});
    await rejectsWith(
      db.service.reverse({ ...actor }, LINK, input, CORR),
      403,
      'CAPABILITY_DISABLED'
    );
    assert.deepEqual(db.calls.created, []);
  } finally {
    capabilities.reset();
  }
});
