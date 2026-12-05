import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost, ExecutionContext } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import type { SessionService } from '../session/session.service';
import {
  ALLOCATE_PERMISSION,
  BankMatchSuggestionsService,
  safeVnd,
} from './bank-match-suggestions.service';
import { SuggestionExceptionFilter } from './suggestion-exception.filter';
import { hasBody, rewriteSuggestionPath } from './suggestion-route-guard';
import { counterpartySignal, suggestBatches, type BatchFacts } from './suggestion-rules';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CSI = '44444444-4444-4444-8444-444444444444';

const line = (over: Partial<Parameters<typeof suggestBatches>[0]> = {}) => ({
  row_number: 2,
  transaction_id: 'FT001',
  // 2026-12-01 09:00 in Vietnam.
  posted_at: new Date('2026-12-01T02:00:00Z'),
  amount_vnd: 1_450_000,
  transfer_reference: 'CK tien COD',
  counterparty_name_masked: 'C*** T*** G*** H*** N***',
  ...over,
});
const batch = (over: Partial<BatchFacts> = {}): BatchFacts => ({
  carrier_account_id: ACC_A,
  carrier_code: 'GHN',
  carrier_statement_import_id: CSI,
  batch_ref: 'GHN-B-7',
  net_vnd: 1_450_000,
  batch_date: '2026-11-28',
  ...over,
});

test('AC-BNK-02-01 amount, date and counterparty suggest a batch, best first', () => {
  const found = suggestBatches(line(), [
    batch({ carrier_account_id: ACC_B, carrier_code: 'GHTK', batch_ref: 'T-1' }),
    batch({ batch_date: '2026-11-20', batch_ref: 'GHN-B-6' }),
    batch(),
  ]);
  assert.deepEqual(
    found.map((s) => [s.batch_ref, s.days_after_batch, s.counterparty, s.confidence]),
    [
      ['GHN-B-7', 3, 'MATCH', 'HIGH'],
      ['GHN-B-6', 11, 'MATCH', 'HIGH'],
      ['T-1', 3, 'NO_MATCH', 'MEDIUM'],
    ]
  );
  // A payer without a name still gets an amount-and-date suggestion.
  const [anon] = suggestBatches(line({ counterparty_name_masked: null }), [batch()]);
  assert.equal(anon.counterparty, 'UNKNOWN');
  assert.equal(anon.confidence, 'MEDIUM');
  assert.equal(counterpartySignal('B*** C*** V***', 'VIETTEL_POST'), 'MATCH');
  assert.equal(counterpartySignal('G*** H*** T*** K***', 'GHN'), 'NO_MATCH');
  assert.equal(counterpartySignal('G*** H*** N***', 'toString'), 'NO_MATCH');
});

test('AC-BNK-02-02 another amount, a day outside the window or an exact reference is not suggested', () => {
  assert.deepEqual(suggestBatches(line({ amount_vnd: 1_450_001 }), [batch()]), []);
  // Posted on 2026-11-27 in Vietnam: before the batch's last reported day.
  assert.deepEqual(
    suggestBatches(line({ posted_at: new Date('2026-11-27T16:59:59Z') }), [batch()]),
    []
  );
  // 2026-11-27T17:00Z is already 2026-11-28 in Vietnam: day 0 counts.
  assert.equal(
    suggestBatches(line({ posted_at: new Date('2026-11-27T17:00:00Z') }), [batch()])[0]
      .days_after_batch,
    0
  );
  assert.equal(
    suggestBatches(line({ posted_at: new Date('2026-12-12T02:00:00Z') }), [batch()])[0]
      .days_after_batch,
    14
  );
  assert.deepEqual(
    suggestBatches(line({ posted_at: new Date('2026-12-13T02:00:00Z') }), [batch()]),
    []
  );
  assert.deepEqual(suggestBatches(line({ transfer_reference: 'GHN-B-7' }), [batch()]), []);
});

type Calls = { batchesQueried: unknown[][]; writes: string[]; lineWhere: unknown[] };

function fakeDb(opts: {
  session?: object | null;
  role?: string;
  permissions?: string[];
  importStatus?: string | null;
  scopes?: string[];
  rows?: object[];
  batches?: object[];
  rejections?: object[];
}) {
  const calls: Calls = { batchesQueried: [], writes: [], lineWhere: [] };
  const write = (name: string) => () => {
    calls.writes.push(name);
    throw new Error('read-only route wrote');
  };
  const tx = {
    deviceSession: {
      findFirst: async () =>
        opts.session === undefined
          ? {
              status: 'ACTIVE',
              is_revoked: false,
              revoked_at: null,
              expires_at: new Date(Date.now() + 86_400_000),
              last_active_at: new Date(),
            }
          : opts.session,
    },
    user: {
      findUnique: async () => ({
        merchant_id: SHOP,
        status: 'ACTIVE',
        role: opts.role ?? 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: opts.scopes ?? ['*'],
      }),
    },
    carrierAccount: {
      findMany: async (args: any) => {
        const ids = args.where.AND[1]?.id?.in as string[] | undefined;
        return [ACC_A, ACC_B].filter((id) => !ids || ids.includes(id)).map((id) => ({ id }));
      },
    },
    bankStatementImport: {
      findFirst: async () =>
        opts.importStatus === null ? null : { id: IMPORT, status: opts.importStatus ?? 'STAGED' },
    },
    bankStatementImportLine: {
      findMany: async (args: { where: unknown }) => {
        calls.lineWhere.push(args.where);
        return (
          opts.rows ?? [
            { ...line(), amount_vnd: 1_450_000n },
            {
              ...line({ row_number: 3, transaction_id: 'FT002', amount_vnd: 99 }),
              amount_vnd: 99n,
            },
          ]
        );
      },
    },
    bankMatchSuggestionRejection: { findMany: async () => opts.rejections ?? [] },
    bankReferenceMatch: { create: write('match') },
    auditLog: { create: write('audit') },
    $queryRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      calls.batchesQueried.push(values);
      return opts.batches ?? [{ ...batch(), net_vnd: 1_450_000n }];
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    getActorPermissions: async () => opts.permissions ?? [ALLOCATE_PERMISSION],
  };
  const service = new BankMatchSuggestionsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls };
}

const actor = { merchantId: SHOP, userId: USER, sessionId: 'sess-1' };

test('AC-BNK-02-03 suggestions require confirmation and the read writes no feature row', async () => {
  const { service, calls } = fakeDb({});
  const data = await service.list(actor, IMPORT);
  assert.equal(data.requires_confirmation, true);
  assert.equal(data.eligible_line_count, 2);
  assert.equal(data.suggested_line_count, 1);
  assert.equal(data.lines_truncated, false);
  assert.deepEqual(data.lines[0], {
    row_number: 2,
    transaction_id: 'FT001',
    posted_at: '2026-12-01T02:00:00.000Z',
    amount_vnd: 1_450_000,
    counterparty_name_masked: 'C*** T*** G*** H*** N***',
    candidates: [
      {
        carrier_account_id: ACC_A,
        carrier_code: 'GHN',
        carrier_statement_import_id: CSI,
        batch_ref: 'GHN-B-7',
        batch_date: '2026-11-28',
        days_after_batch: 3,
        counterparty: 'MATCH',
        confidence: 'HIGH',
      },
    ],
    candidates_truncated: false,
  });
  assert.deepEqual(calls.writes, []);
  // Only the amounts of eligible lines are looked up.
  assert.deepEqual(calls.batchesQueried[0].slice(1), [
    [ACC_A, ACC_B],
    ['1450000', '99'],
  ]);
});

test('AC-BNK-02-04 only batches of accounts in the caller scope are looked up', async () => {
  const narrow = fakeDb({ role: 'ACCOUNTANT', scopes: [ACC_B] });
  await narrow.service.list(actor, IMPORT);
  assert.deepEqual(narrow.calls.batchesQueried[0][1], [ACC_B]);
  const none = fakeDb({ scopes: [] });
  const data = await none.service.list(actor, IMPORT);
  assert.equal(none.calls.batchesQueried.length, 0, 'an empty scope never queries batches');
  assert.equal(data.suggested_line_count, 0);
});

const rejects = async (p: Promise<unknown>, status: number, code: string) => {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    const body = e.getResponse() as { error: { code: string; next_action?: string } };
    assert.equal(e.getStatus(), status);
    assert.equal(body.error.code, code);
    if (status === 401) assert.equal(body.error.next_action, 'LOGIN');
    return true;
  });
};

test('AC-BNK-02-05 session, grant, id and import state are checked in order', async () => {
  const expired = { status: 'ACTIVE', is_revoked: false, revoked_at: null };
  await rejects(
    fakeDb({
      session: { ...expired, expires_at: new Date(Date.now() - 1), last_active_at: new Date() },
    }).service.list(actor, 'not-a-uuid'),
    401,
    'SESSION_INVALID'
  );
  await rejects(
    fakeDb({ permissions: ['order:view_create'] }).service.list(actor, 'not-a-uuid'),
    403,
    'FORBIDDEN'
  );
  await rejects(fakeDb({}).service.list(actor, 'invalid'), 404, 'RESOURCE_NOT_FOUND');
  await rejects(
    fakeDb({ importStatus: null }).service.list(actor, IMPORT),
    404,
    'RESOURCE_NOT_FOUND'
  );
  await rejects(
    fakeDb({ importStatus: 'BLOCKED' }).service.list(actor, IMPORT),
    409,
    'IMPORT_NOT_STAGED'
  );
  await rejects(
    fakeDb({ batches: [{ ...batch(), net_vnd: 2n ** 60n }] }).service.list(actor, IMPORT),
    500,
    'INTERNAL_ERROR'
  );
  assert.throws(() => safeVnd(-1n));
  assert.equal(safeVnd(12n), 12);
});

test('AC-BNK-02-06 the route takes no body and an undecodable id reaches the canonical 404', () => {
  assert.equal(hasBody({ 'content-length': '00' }), false);
  assert.equal(hasBody({ 'content-length': '2' }), true);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
  assert.equal(hasBody({ 'content-length': 'x' }), true);
  assert.equal(
    rewriteSuggestionPath('/api/v1/bank-statements/imports/%FF/match-suggestions?x=1'),
    '/api/v1/bank-statements/imports/invalid/match-suggestions?x=1'
  );
  const ok = `/api/v1/bank-statements/imports/${IMPORT}/match-suggestions`;
  assert.equal(rewriteSuggestionPath(ok), ok);
});

test('D8 a database outage in the session check before the service is a retryable 503', async () => {
  const outage = new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
    code: 'P1001',
    clientVersion: 'test',
  });
  const sessions = {
    validateSession: async () => {
      throw outage;
    },
  };
  const { token } = signAccessToken(
    { sub: USER, sid: 'sess-1', mid: SHOP, role: 'OWNER', st: 'ACTIVE' } as never,
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const req = { headers: { authorization: `Bearer ${token}` }, correlationId: 'c-1' };
  const ctx = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  const guard = new SessionGuard(sessions as unknown as SessionService);
  const raised = await guard.canActivate(ctx).then(
    () => assert.fail('the guard must not pass'),
    (err: unknown) => err
  );
  assert.equal(raised, outage);

  const answer = (exception: unknown) => {
    const out: { status?: number; body?: string } = {};
    const res = {
      status: (s: number) => ((out.status = s), res),
      setHeader: () => res,
      end: (b: string) => ((out.body = b), res),
    };
    const host = {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ArgumentsHost;
    const logged = console.error;
    console.error = () => {};
    try {
      new SuggestionExceptionFilter().catch(exception, host);
    } finally {
      console.error = logged;
    }
    return { status: out.status, error: JSON.parse(out.body ?? '{}').error };
  };
  assert.deepEqual(answer(raised), {
    status: 503,
    error: {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Chưa tải được gợi ý khớp, hãy thử lại',
      retryable: true,
    },
  });
  // A defect that is not a connectivity failure stays FEAT-IMP-05's 500.
  assert.equal(answer(new TypeError('defect')).status, 500);
  // Canonical errors pass through unchanged.
  const expired = new CanonicalApiException(401, 'SESSION_INVALID', 'Phiên hết hạn');
  assert.equal(answer(expired).error.next_action, 'LOGIN');
});

test('AC-BNK-02-07/08 the read hides linked lines and rejected candidates, keeping the others', async () => {
  const LINE_ID = '55555555-5555-4555-8555-555555555555';
  const rows = [{ ...line(), id: LINE_ID, amount_vnd: 1_450_000n }];
  const batches = [
    { ...batch(), net_vnd: 1_450_000n },
    { ...batch({ batch_ref: 'GHN-B-8' }), net_vnd: 1_450_000n },
  ];
  const rejections = [{ bank_line_id: LINE_ID, carrier_account_id: ACC_A, batch_ref: 'GHN-B-7' }];
  const { service, calls } = fakeDb({ rows, batches, rejections });
  const data = await service.list(actor, IMPORT);
  // D15: a line with a live link of either kind is not eligible any more.
  assert.deepEqual((calls.lineWhere[0] as { reference_match: unknown }).reference_match, {
    is: null,
  });
  assert.deepEqual(
    data.lines[0].candidates.map((c) => c.batch_ref),
    ['GHN-B-8']
  );
  const none = fakeDb({ rows, batches: [batches[0]], rejections });
  assert.equal((await none.service.list(actor, IMPORT)).suggested_line_count, 0);
});
