import 'reflect-metadata';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import {
  parseAllocationBody,
  readAllocationBody,
  registerAllocationBodyParser,
} from './allocation-body-parser';
import {
  allocationIdempotencyKey,
  allocationInput,
  type AllocationInput,
} from './allocation-input';
import { refuseAllocation, safeVnd } from './allocation-rules';
import { BankAllocationsController } from './bank-allocations.controller';
import { ALLOCATE_PERMISSION, BankAllocationsService } from './bank-allocations.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CSI = '44444444-4444-4444-8444-444444444444';
const SESSION = '55555555-5555-4555-8555-555555555555';
const KEY = 'bank-allocation-test-key';
const actor = { merchantId: SHOP, userId: USER, sessionId: SESSION };
const input = (over: Partial<AllocationInput> = {}): AllocationInput => ({
  bank_line_id: LINE,
  carrier_account_id: ACC,
  batch_ref: 'GHN-B-7',
  amount_vnd: 400_000,
  ...over,
});

type Calls = {
  sql: string[];
  lineLocks: string[];
  created: object[];
  audits: Array<Record<string, any>>;
  receipts: Array<{
    merchant_id: string;
    idempotency_key: string;
    request_hash: string;
    result_snapshot: unknown;
  }>;
};

function fakeDb(opts: {
  permissions?: string[];
  session?: object | null;
  line?: object | null;
  account?: boolean;
  user?: object;
  batch?: object | null;
  same?: object | null;
  sums?: { line: bigint; batch: bigint };
}) {
  const calls: Calls = { sql: [], lineLocks: [], created: [], audits: [], receipts: [] };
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
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: ['*'],
        carrier_account_scopes: [ACC],
        ...opts.user,
      }),
    },
    carrierAccount: {
      findFirst: async (args: { where: { AND: Array<Record<string, any>> } }) => {
        calls.sql.push(`account-scope:${JSON.stringify(args.where.AND[1])}`);
        return opts.account === false ? null : { id: ACC };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      calls.sql.push(text.replace(/\s+/g, ' ').trim().slice(0, 40));
      // FEAT-BAT-03 A2: the batch was never promoted into a settlement period.
      if (text.includes('FOR SHARE OF p')) return [];
      const lineLock = text.match(/FOR (?:NO KEY )?UPDATE OF l/);
      if (lineLock) {
        calls.lineLocks.push(lineLock[0]);
        return opts.line === null
          ? []
          : [
              {
                transaction_id: 'FT001',
                amount_vnd: 1_000_000n,
                direction: 'CREDIT',
                status: 'VALID',
                is_duplicate: false,
                import_status: 'STAGED',
                ...opts.line,
              },
            ];
      }
      if (text.includes('carrier_statement_imports')) {
        return opts.batch === null
          ? []
          : [{ carrier_statement_import_id: CSI, net_vnd: 700_000n, ...opts.batch }];
      }
      if (text.includes('pg_advisory_xact_lock')) return [{ locked: 1 }];
      if (text.includes('FROM bank_allocations')) return [opts.sums ?? { line: 0n, batch: 0n }];
      throw new Error(`unexpected SQL ${text}`);
    },
    bankAllocationCommand: {
      findUnique: async ({
        where,
      }: {
        where: { merchant_id_idempotency_key: { merchant_id: string; idempotency_key: string } };
      }) => {
        const query = where.merchant_id_idempotency_key;
        return (
          calls.receipts.find(
            (r) =>
              r.merchant_id === query.merchant_id && r.idempotency_key === query.idempotency_key
          ) ?? null
        );
      },
      create: async ({ data }: { data: Calls['receipts'][number] }) => {
        calls.receipts.push(structuredClone(data));
      },
    },
    bankAllocation: {
      findFirst: async () => opts.same ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.created.push(data);
        return { id: '66666666-6666-4666-8666-666666666666', created_at: new Date(0), ...data };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, any> }) => calls.audits.push(data),
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, _a: unknown, perms: string[]) => {
      const held = new Set(opts.permissions ?? [ALLOCATE_PERMISSION]);
      if (!perms.every((p) => held.has(p))) {
        throw new CanonicalApiException(403, 'FORBIDDEN', 'no');
      }
    },
  };
  const service = new BankAllocationsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls };
}

const run = (db: ReturnType<typeof fakeDb>, over: Partial<AllocationInput> = {}) =>
  db.service.allocate(actor, input(over), KEY, '77777777-7777-4777-8777-777777777777');

async function rejectsWith(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-BNK-03-01 a confirmed link keeps its amount and both sides totals, audited without references', async () => {
  const db = fakeDb({ sums: { line: 300_000n, batch: 200_000n } });
  const result = await run(db);
  assert.equal(result.created, true);
  // Reservation of the line must coexist with the reversal's foreign-key check.
  assert.deepEqual(db.calls.lineLocks, ['FOR NO KEY UPDATE OF l']);
  assert.deepEqual(db.calls.created, [
    {
      merchant_id: SHOP,
      bank_line_id: LINE,
      carrier_account_id: ACC,
      batch_ref: 'GHN-B-7',
      carrier_statement_import_id: CSI,
      amount_vnd: 400_000n,
      allocated_by: USER,
    },
  ]);
  const d = result.data;
  assert.equal(d.amount_vnd, 400_000);
  assert.equal(d.transaction_id, 'FT001');
  assert.deepEqual(
    [d.line_allocated_vnd, d.line_remaining_vnd, d.batch_allocated_vnd, d.batch_remaining_vnd],
    [700_000, 300_000, 600_000, 100_000]
  );
  const [audit] = db.calls.audits;
  assert.equal(audit.action, 'bank_allocation.created');
  assert.doesNotMatch(JSON.stringify(audit), /FT001|GHN-B-7/);
  // D5: the line row is locked before the batch lock, and both before the totals are read.
  const order = db.calls.sql.map((s) => s.split(' ').slice(0, 3).join(' '));
  const at = (needle: string) => db.calls.sql.findIndex((s) => s.includes(needle));
  assert.ok(at('l.transaction_id') < at('pg_advisory'), order.join(' | '));
  assert.ok(at('pg_advisory') < at('COALESCE'), order.join(' | '));
  // A request that waited for the batch lock checks against the net committed meanwhile.
  assert.ok(at('pg_advisory') < at('SELECT i.id::text'), order.join(' | '));
});

test('AC-BNK-03-02 a line is never allocated beyond its amount, across batches', async () => {
  // Many-to-many: one line of 1 000 000 split 600 000 + 400 000 fits; one more VND does not.
  const totals = {
    line_amount_vnd: 1_000_000,
    line_allocated_vnd: 600_000,
    batch_net_vnd: 5_000_000,
    batch_allocated_vnd: 0,
  };
  assert.equal(refuseAllocation(400_000, totals), null);
  assert.equal(refuseAllocation(400_001, totals), 'LINE_OVER_ALLOCATED');
  const db = fakeDb({ sums: { line: 600_001n, batch: 0n }, batch: { net_vnd: 5_000_000n } });
  await rejectsWith(run(db), 409, 'LINE_OVER_ALLOCATED');
  assert.deepEqual(db.calls.created, []);
  assert.deepEqual(db.calls.audits, []);
});

test('AC-BNK-03-03 a batch is never allocated beyond its net transfer, across lines', async () => {
  const totals = {
    line_amount_vnd: 1_000_000,
    line_allocated_vnd: 0,
    batch_net_vnd: 700_000,
    batch_allocated_vnd: 300_000,
  };
  assert.equal(refuseAllocation(400_000, totals), null);
  assert.equal(refuseAllocation(400_001, totals), 'BATCH_OVER_ALLOCATED');
  // A batch whose fees exceed its COD has nothing to receive.
  assert.equal(refuseAllocation(1, { ...totals, batch_net_vnd: -5 }), 'BATCH_OVER_ALLOCATED');
  await rejectsWith(
    run(fakeDb({ sums: { line: 0n, batch: 300_001n } })),
    409,
    'BATCH_OVER_ALLOCATED'
  );
  await rejectsWith(
    run(fakeDb({ batch: { net_vnd: 0n } }), { amount_vnd: 1 }),
    409,
    'BATCH_OVER_ALLOCATED'
  );
});

test('AC-BNK-03-04 the same link with the same amount is a replay; another amount conflicts', async () => {
  const same = {
    id: '66666666-6666-4666-8666-666666666666',
    merchant_id: SHOP,
    bank_line_id: LINE,
    carrier_account_id: ACC,
    batch_ref: 'GHN-B-7',
    carrier_statement_import_id: CSI,
    amount_vnd: 400_000n,
    allocated_by: USER,
    created_at: new Date(0),
  };
  const replay = fakeDb({ same, sums: { line: 400_000n, batch: 400_000n } });
  const result = await run(replay);
  assert.equal(result.created, false);
  assert.equal(result.data.line_remaining_vnd, 600_000);
  assert.deepEqual(replay.calls.created, []);
  assert.deepEqual(replay.calls.audits, []);
  await rejectsWith(run(fakeDb({ same }), { amount_vnd: 400_001 }), 409, 'ALLOCATION_EXISTS');
});

test('accepted commands read the recorded snapshot before checking mutable eligibility or balances', async () => {
  const line = { import_status: 'STAGED' };
  const db = fakeDb({ line });
  const original = await run(db);
  assert.equal(original.created, true);
  assert.equal(db.calls.receipts.length, 1);
  assert.equal(db.calls.receipts[0].merchant_id, SHOP);
  assert.equal(db.calls.receipts[0].idempotency_key, KEY);
  assert.match(db.calls.receipts[0].request_hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(db.calls.receipts[0].result_snapshot, original.data);

  line.import_status = 'BLOCKED';
  assert.deepEqual(await run(db), { created: false, data: original.data });
  await rejectsWith(run(db, { amount_vnd: 400_001 }), 409, 'IDEMPOTENCY_CONFLICT');
  assert.equal(db.calls.created.length, 1);
  assert.equal(db.calls.audits.length, 1);
  assert.equal(db.calls.receipts.length, 1);
});

test('allocation idempotency header is required, bounded and not echoed in validation errors', () => {
  assert.equal(allocationIdempotencyKey(KEY), KEY);
  for (const candidate of [undefined, '', 'x'.repeat(129), KEY + ', ' + KEY, [KEY]]) {
    assert.throws(
      () => allocationIdempotencyKey(candidate),
      (error: unknown) => {
        assert.ok(error instanceof CanonicalApiException);
        assert.equal(error.getStatus(), 400);
        assert.equal(error.fields?.[0]?.field, 'Idempotency-Key');
        assert.equal(
          error.fields?.[0]?.code,
          candidate === undefined ? 'REQUIRED' : 'INVALID_FORMAT'
        );
        assert.doesNotMatch(JSON.stringify(error.getResponse()), /bank-allocation-test-key/);
        return true;
      }
    );
  }
});

test('AC-BNK-03-05 denials, scope, eligibility and fail-closed amounts', async () => {
  await rejectsWith(run(fakeDb({ permissions: [] })), 403, 'FORBIDDEN');
  const stale = { status: 'ACTIVE', is_revoked: false, revoked_at: null };
  const old = new Date(Date.now() - 31 * 86_400_000);
  const expired = fakeDb({
    session: { ...stale, expires_at: new Date(Date.now() + 1e9), last_active_at: old },
  });
  await assert.rejects(
    run(expired),
    (e: any) => e.code === 'SESSION_INVALID' && e.next_action === 'LOGIN'
  );
  await rejectsWith(run(fakeDb({ line: null })), 404, 'RESOURCE_NOT_FOUND');
  await rejectsWith(run(fakeDb({ line: { import_status: 'BLOCKED' } })), 409, 'IMPORT_NOT_STAGED');
  for (const line of [{ direction: 'DEBIT' }, { is_duplicate: true }, { status: 'ERROR' }]) {
    await rejectsWith(run(fakeDb({ line })), 409, 'LINE_NOT_ELIGIBLE');
  }
  // An account outside the grants is not found and its batch is never read.
  const outside = fakeDb({ account: false });
  await rejectsWith(run(outside), 404, 'RESOURCE_NOT_FOUND');
  assert.ok(outside.calls.sql.some((s) => s.startsWith('account-scope:{"id":{"in":[')));
  assert.equal(
    outside.calls.sql.some((s) => s.includes('SELECT i.id::text')),
    false
  );
  await rejectsWith(run(fakeDb({ batch: null })), 404, 'RESOURCE_NOT_FOUND');
  // D4: an inaccessible account and an unknown reference give the very same 404 body.
  const body404 = async (db: ReturnType<typeof fakeDb>) => {
    const err = await run(db).then(
      () => assert.fail('expected 404'),
      (e: unknown) => e as CanonicalApiException
    );
    return JSON.stringify({ status: err.getStatus(), body: err.getResponse(), fields: err.fields });
  };
  const unknownRef = await body404(fakeDb({ batch: null }));
  assert.equal(await body404(fakeDb({ account: false })), unknownRef);
  assert.equal(await body404(fakeDb({ user: { role: 'PLATFORM_ADMIN' } })), unknownRef);
  await rejectsWith(run(fakeDb({ line: { amount_vnd: 2n ** 53n } })), 500, 'INTERNAL_ERROR');
  assert.equal(safeVnd(-5n, true), -5);
  assert.throws(() => safeVnd(-1n), CanonicalApiException);
  assert.throws(() => safeVnd(null), CanonicalApiException);
});

test('AC-BNK-03-06 the body is strict: exact integers, closed keys, no echoed values', () => {
  const json = 'application/json';
  const body = (text: string) => parseAllocationBody(json, Buffer.from(text));
  const ok = `{"bank_line_id":"${LINE.toUpperCase()}","carrier_account_id":"${ACC}","batch_ref":"GHN-B-7","amount_vnd":400000}`;
  assert.deepEqual(allocationInput(body(ok)), input());
  const fieldCodes = (text: string) => {
    try {
      allocationInput(body(text));
    } catch (err) {
      const fields = (err as CanonicalApiException).fields ?? [];
      assert.doesNotMatch(JSON.stringify(err), /x y z|9007199254740992/);
      return fields.map((f) => `${f.field}:${f.code}`);
    }
    return [];
  };
  for (const literal of ['400000.0', '4e5', '9007199254740993', '0', '-1', '"400000"']) {
    assert.deepEqual(
      fieldCodes(ok.replace('400000', literal)),
      ['amount_vnd:INVALID_AMOUNT'],
      literal
    );
  }
  assert.deepEqual(fieldCodes(ok.replace('"GHN-B-7"', '"x y z"')), ['batch_ref:INVALID_FORMAT']);
  assert.deepEqual(fieldCodes(ok.replace('}', ',"note":1}')), ['body:UNKNOWN_FIELD']);
  assert.deepEqual(fieldCodes('{}'), [
    'bank_line_id:REQUIRED',
    'carrier_account_id:REQUIRED',
    'batch_ref:REQUIRED',
    'amount_vnd:REQUIRED',
  ]);
  assert.throws(() => body(ok.replace('}', ',"amount_vnd":1}')), /duplicate/);
  assert.throws(() => parseAllocationBody('text/plain', Buffer.from(ok)));
  assert.throws(() => body(''));
});

function pendingRequest(text: string) {
  const req = Object.assign(new PassThrough(), {
    method: 'POST',
    url: '/api/v1/bank-allocations',
    headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
  }) as unknown as BankBodyRequest;
  (req as unknown as PassThrough).end(text);
  return req;
}

test('AC-BNK-03-05 review round 3: a shopless session gets 403 before the body is read (D7)', async () => {
  let reader: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerAllocationBodyParser({ use: (fn: typeof reader) => (reader = fn) });
  const controller = new BankAllocationsController(
    { allocate: () => assert.fail('never allocated') } as never,
    {} as never,
    {} as never
  );
  const status = (code: number) => (e: unknown) =>
    e instanceof CanonicalApiException && e.getStatus() === code;
  const malformed = '{not json';
  const oversized = `{"x":"${'a'.repeat(5_000)}"}`;
  for (const text of [malformed, oversized]) {
    const req = pendingRequest(text);
    let nexted = false;
    reader(
      req,
      { writeHead: () => assert.fail('the reader never answers') },
      () => (nexted = true)
    );
    assert.equal(nexted, true);
    assert.equal(req.readableFlowing, null, 'the stream is left unread');
    assert.equal(req.headers['content-length'], undefined, 'the global JSON parser skips it');
    const shopless = Object.assign(req, { actorContext: { userId: 'u1' } });
    await assert.rejects(controller.allocate(shopless as never, {} as never), status(403));
    assert.equal(req.readableFlowing, null, 'still unread after the 403');
  }

  // With a shop, the body is read after the check: malformed JSON is 400, oversize 413.
  const shop = { userId: 'u1', merchantId: 'm1' };
  for (const [text, code, field] of [
    [malformed, 400, 'INVALID_JSON'],
    [oversized, 413, 'TOO_LONG'],
  ] as const) {
    const pending = pendingRequest(text);
    reader(pending, {}, () => undefined);
    await assert.rejects(
      controller.allocate(Object.assign(pending, { actorContext: shop }) as never, {} as never),
      (e: unknown) => status(code)(e) && (e as CanonicalApiException).fields?.[0]?.code === field
    );
  }
  // The deferred reader keeps the exact-integer rule: `1.0` becomes NaN, an invalid amount.
  const exact = pendingRequest('{"amount_vnd":1000}');
  reader(exact, {}, () => undefined);
  assert.deepEqual(await readAllocationBody(exact), { amount_vnd: 1000 });
  const inexact = pendingRequest('{"amount_vnd":1000.0}');
  reader(inexact, {}, () => undefined);
  assert.ok(
    Number.isNaN(((await readAllocationBody(inexact)) as { amount_vnd: number }).amount_vnd)
  );
});

test('FEAT-ADM-06 a shop without COD_BANK_RECONCILIATION is refused before any write', async () => {
  capabilities.disable('COD_BANK_RECONCILIATION');
  try {
    const db = fakeDb({});
    await rejectsWith(
      db.service.allocate({ ...actor }, input(), KEY, '77777777-7777-4777-8777-777777777777'),
      403,
      'CAPABILITY_DISABLED'
    );
    assert.deepEqual(db.calls.created, []);
  } finally {
    capabilities.reset();
  }
});
