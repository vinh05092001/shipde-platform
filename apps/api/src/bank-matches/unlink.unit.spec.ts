import 'reflect-metadata';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { AllocationActor } from '../bank-allocations/allocation-scope';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import type { PrismaService } from '../prisma/prisma.service';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';
import type { RbacService } from '../rbac/rbac.service';
import { ReferenceMatchesController } from './reference-matches.controller';
import { registerUnlinkBodyParser, rewriteUnlinkPath } from './unlink-body-parser';
import { unlinkInput, type UnlinkInput } from './unlink-input';
import { UNLINK_PERMISSIONS, UnlinkService } from './unlink.service';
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
const actor = { merchantId: SHOP, userId: USER, sessionId: 's' } as AllocationActor;
const input: UnlinkInput = { reason_code: 'WRONG_BATCH', note: 'Nhầm bảng kê GHN-B-7' };

const link = {
  id: LINK,
  merchant_id: SHOP,
  bank_line_id: LINE,
  transaction_id: 'FT-SECRET-1',
  carrier_account_id: ACC,
  carrier_statement_import_id: CSI,
  batch_ref: 'GHN-B-7',
  match_kind: 'EXACT_REFERENCE',
  matched_by: USER,
  created_at: new Date(0),
};
const stored = {
  match_id: LINK,
  merchant_id: SHOP,
  bank_line_id: LINE,
  transaction_id: 'FT-SECRET-1',
  carrier_account_id: ACC,
  carrier_statement_import_id: CSI,
  batch_ref: 'GHN-B-7',
  match_kind: 'EXACT_REFERENCE',
  matched_by: USER,
  matched_at: new Date(0),
  unlinked_by: USER,
  unlinked_at: new Date(1000),
  ...input,
};

function fakeDb(opts: {
  permissions?: string[];
  link?: object | null;
  unlink?: object | null;
  account?: boolean;
  deleteCount?: number;
}) {
  const calls = {
    steps: [] as string[],
    created: [] as Array<Record<string, unknown>>,
    deleted: [] as unknown[],
    audits: [] as Array<Record<string, any>>,
    tx: [] as unknown[],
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
    user: {
      findFirst: async () => ({
        role: 'OWNER',
        custom_role_id: 'finance',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: [ACC],
      }),
    },
    carrierAccount: { findFirst: async () => (opts.account === false ? null : { id: ACC }) },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      // D14: the run's shop lock, so unlinks and runs of one shop are serialized.
      assert.match(text, /FROM merchants WHERE id = \?::uuid FOR NO KEY UPDATE/);
      calls.steps.push('lock');
      return [];
    },
    bankReferenceMatch: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.merchant_id, SHOP);
        return opts.link === null ? null : { ...link, ...opts.link };
      },
      deleteMany: async (args: unknown) => {
        calls.steps.push('delete');
        calls.deleted.push(args);
        return { count: opts.deleteCount ?? 1 };
      },
    },
    bankReferenceUnlink: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.merchant_id, SHOP);
        return opts.unlink ? { ...stored, ...opts.unlink } : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.steps.push('copy');
        calls.created.push(data);
        return { ...data, unlinked_at: new Date(1000) };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, any> }) => {
        calls.steps.push('audit');
        calls.audits.push(data);
      },
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown, options: unknown) => {
      calls.tx.push(options);
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, _a: unknown, perms: string[]) => {
      calls.steps.push('authorize');
      const held = new Set(opts.permissions ?? UNLINK_PERMISSIONS);
      if (!perms.every((p) => held.has(p))) throw new CanonicalApiException(403, 'FORBIDDEN', 'no');
    },
  };
  const service = new UnlinkService(db as unknown as PrismaService, rbac as unknown as RbacService);
  return { service, calls };
}

const run = (db: ReturnType<typeof fakeDb>, over: Partial<UnlinkInput> = {}, id = LINK) =>
  db.service.unlink(actor, id, { ...input, ...over }, CORR);

test('a zero-row scoped unlink delete returns the existing not-found error without audit', async () => {
  const missed = fakeDb({ deleteCount: 0 });
  const absent = fakeDb({ link: null, unlink: null });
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

test('AC-BNK-01-09 a Finance approver unlinks: copied, deleted, masked audit; replay 200, other 409', async () => {
  const db = fakeDb({});
  const result = await run(db);
  assert.equal(result.created, true);
  assert.deepEqual(db.calls.steps, ['lock', 'authorize', 'copy', 'delete', 'audit']);
  assert.deepEqual(db.calls.tx, [
    { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 20_000 },
  ]);
  assert.deepEqual(db.calls.created, [
    {
      match_id: LINK,
      merchant_id: SHOP,
      bank_line_id: LINE,
      transaction_id: 'FT-SECRET-1',
      carrier_account_id: ACC,
      carrier_statement_import_id: CSI,
      batch_ref: 'GHN-B-7',
      match_kind: 'EXACT_REFERENCE',
      matched_by: USER,
      matched_at: new Date(0),
      unlinked_by: USER,
      reason_code: 'WRONG_BATCH',
      note: input.note,
    },
  ]);
  assert.deepEqual(db.calls.deleted, [{ where: { id: LINK, merchant_id: SHOP } }]);
  assert.equal(result.data.unlinked_at, new Date(1000).toISOString());
  assert.equal(result.data.note, input.note);
  const [audit] = db.calls.audits;
  assert.equal(audit.action, 'bank_reference_match.unlinked');
  assert.equal(audit.entity_id, LINK);
  assert.equal(audit.merchant_id, SHOP);
  assert.deepEqual(audit.new_value, { unlinked: true, reason_code: 'WRONG_BATCH' });
  assert.equal(audit.reason, `correlation_id:${CORR}`);
  assert.doesNotMatch(JSON.stringify(audit), /Nhầm|GHN-B-7|FT-SECRET/);

  // The link is gone (unlinked by the request this one waited for): the same request is a replay.
  const replay = fakeDb({ link: null, unlink: {} });
  const again = await run(replay);
  assert.equal(again.created, false);
  assert.equal(again.data.match_id, LINK);
  assert.deepEqual(replay.calls.steps, ['lock', 'authorize']);
  assert.deepEqual(replay.calls.audits, []);
  for (const over of [{ reason_code: 'DUPLICATE' as const }, { note: 'khác' }]) {
    await rejectsWith(run(fakeDb({ link: null, unlink: {} }), over), 409, 'MATCH_UNLINKED');
  }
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

test('AC-BNK-01-11 unlink refusals: grants, identical 404, strict body read after the shop check', async () => {
  // D13: both grants on the route and again in the transaction; an Accountant is refused.
  const required = Reflect.getMetadata(
    PERMISSIONS_KEY,
    ReferenceMatchesController.prototype.unlink
  );
  assert.deepEqual(required, [
    'reconciliation:allocate_bank_receipt',
    'reconciliation:approve_rate_policy',
  ]);
  const accountant = fakeDb({ permissions: ['reconciliation:allocate_bank_receipt'] });
  await rejectsWith(run(accountant), 403, 'FORBIDDEN');
  assert.deepEqual(accountant.calls.created, []);

  // D14: unknown or foreign, malformed, out-of-scope live link, out-of-scope unlinked: one 404.
  const body404 = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => assert.fail('expected 404'),
      (e: unknown) => e as CanonicalApiException
    );
    return JSON.stringify({ status: err.getStatus(), body: err.getResponse(), fields: err.fields });
  };
  const unknown = await body404(run(fakeDb({ link: null, unlink: null })));
  assert.match(unknown, /"match_id"/);
  assert.equal(await body404(run(fakeDb({}), {}, 'invalid')), unknown);
  const outside = fakeDb({ account: false });
  assert.equal(await body404(run(outside)), unknown);
  assert.deepEqual(outside.calls.created, []);
  assert.deepEqual(outside.calls.deleted, []);
  assert.equal(await body404(run(fakeDb({ link: null, unlink: {}, account: false }))), unknown);

  // D16: strict body; errors name the field, never the value.
  const codes = (body: unknown) => {
    try {
      unlinkInput(body);
    } catch (err) {
      assert.equal((err as CanonicalApiException).getStatus(), 400);
      assert.doesNotMatch(JSON.stringify(err), /SECRET/);
      return (err as CanonicalApiException).fields?.map((f) => `${f.field}:${f.code}`);
    }
    return 'ok';
  };
  assert.equal(unlinkInput({ reason_code: 'OTHER', note: 'Café' }).note, 'Café');
  assert.deepEqual(codes({}), ['reason_code:REQUIRED', 'note:REQUIRED']);
  assert.deepEqual(codes({ reason_code: 'SECRET', note: '   ' }), [
    'reason_code:INVALID_VALUE',
    'note:REQUIRED',
  ]);
  assert.deepEqual(codes({ ...input, note: 'SECRET\u0007' }), ['note:INVALID_VALUE']);
  assert.deepEqual(codes({ ...input, note: 'x'.repeat(501) }), ['note:INVALID_VALUE']);
  assert.equal(codes({ ...input, note: 'ạ'.repeat(500) }), 'ok');
  assert.deepEqual(codes({ ...input, SECRET: 1 }), ['body:UNKNOWN_FIELD']);
  assert.deepEqual(codes([input]), ['body:INVALID_TYPE']);

  // An undecodable id is rewritten to a fixed unknown value before Express decodes it.
  const url = `/api/v1/bank-reference-matches/${LINK}/unlink`;
  assert.equal(
    rewriteUnlinkPath('/api/v1/bank-reference-matches/%FF/unlink?x=1'),
    '/api/v1/bank-reference-matches/invalid/unlink?x=1'
  );
  assert.equal(rewriteUnlinkPath(url), url);

  // The body is set aside unread; a shopless session is 403 and a bad id 404 before it is read;
  // with a shop and a valid id, malformed JSON is 400 and an oversized body 413.
  let reader: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerUnlinkBodyParser({ use: (fn: typeof reader) => (reader = fn) });
  const controller = new ReferenceMatchesController(
    {} as never,
    { unlink: () => assert.fail('never unlinked') } as never
  );
  const status = (code: number) => (e: unknown) =>
    e instanceof CanonicalApiException && e.getStatus() === code;
  for (const [ctx, id, code] of [
    [{ userId: USER }, LINK, 403],
    [{ userId: USER, merchantId: SHOP }, 'invalid', 404],
  ] as const) {
    const req = pendingRequest('{not json', url);
    reader(req, {}, () => undefined);
    assert.equal(req.readableFlowing, null);
    await assert.rejects(
      controller.unlink(Object.assign(req, { actorContext: ctx }) as never, {} as never, id),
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
      controller.unlink(Object.assign(req, shop) as never, {} as never, LINK),
      status(code)
    );
  }
  // Other methods and paths are left to the global parser.
  const get = Object.assign(pendingRequest('{}', url), { method: 'GET' });
  let nexted = false;
  reader(get, {}, () => (nexted = true));
  assert.equal(nexted, true);
  assert.equal(get.readableFlowing, null);
});

test('FEAT-ADM-06 a shop without COD_BANK_RECONCILIATION is refused before any write', async () => {
  capabilities.disable('COD_BANK_RECONCILIATION');
  try {
    const db = fakeDb({});
    await rejectsWith(
      db.service.unlink({ ...actor }, LINK, input, CORR),
      403,
      'CAPABILITY_DISABLED'
    );
    assert.deepEqual(db.calls.created, []);
  } finally {
    capabilities.reset();
  }
});
