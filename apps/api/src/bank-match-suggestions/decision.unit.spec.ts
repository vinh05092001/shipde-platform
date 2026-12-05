import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { AllocationActor } from '../bank-allocations/allocation-scope';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { BankMatchSuggestionsController } from './bank-match-suggestions.controller';
import { ALLOCATE_PERMISSION } from './bank-match-suggestions.service';
import { registerDecisionBodyParser, rewriteDecisionPath } from './decision-body-parser';
import { decisionInput, type DecisionInput } from './decision-input';
import { SuggestionDecisionService } from './decision.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const CSI = '44444444-4444-4444-8444-444444444444';
const LINE = '55555555-5555-4555-8555-555555555555';
const LINK = '66666666-6666-4666-8666-666666666666';
const CORR = '77777777-7777-4777-8777-777777777777';
const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actor = { merchantId: SHOP, userId: USER, sessionId: 's' } as AllocationActor;
const confirm: DecisionInput = {
  transaction_id: 'FT-SECRET-1',
  carrier_account_id: ACC,
  batch_ref: 'GHN-B-7',
  decision: 'CONFIRM',
  reason_code: null,
};
const reject: DecisionInput = { ...confirm, decision: 'REJECT', reason_code: 'WRONG_PAYER' };
const batch = {
  carrier_account_id: ACC,
  carrier_code: 'GHN',
  carrier_statement_import_id: CSI,
  batch_ref: 'GHN-B-7',
  net_vnd: 1_450_000n,
  batch_date: '2026-11-28',
};

function fakeDb(
  opts: {
    deny?: boolean;
    session?: object;
    importStatus?: string | null;
    line?: object | null;
    account?: boolean;
    rejection?: object;
    batches?: object[];
    duplicate?: boolean;
  } = {}
) {
  const calls = {
    steps: [] as string[],
    audits: [] as Array<Record<string, any>>,
    created: [] as any[],
  };
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (/FOR NO KEY UPDATE/.test(strings.join('?'))) {
        calls.steps.push('lock');
        return [];
      }
      calls.steps.push('batches');
      assert.deepEqual(values.slice(1), [[ACC], ['1450000']]);
      return opts.batches ?? [batch];
    },
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + 86_400_000),
        last_active_at: new Date(),
        ...opts.session,
      }),
    },
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: [ACC],
      }),
    },
    carrierAccount: { findFirst: async () => (opts.account === false ? null : { id: ACC }) },
    bankStatementImport: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.merchant_id, SHOP);
        return opts.importStatus === null
          ? null
          : { id: IMPORT, status: opts.importStatus ?? 'STAGED' };
      },
    },
    bankStatementImportLine: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.merchant_id, SHOP);
        assert.equal(where.direction, 'CREDIT');
        assert.equal(where.is_duplicate, false);
        if (opts.line === null) return null;
        return {
          id: LINE,
          row_number: 2,
          posted_at: new Date('2026-12-01T02:00:00Z'),
          amount_vnd: 1_450_000n,
          transfer_reference: 'CK tien COD',
          counterparty_name_masked: 'C*** T*** G*** H*** N***',
          reference_match: null,
          ...opts.line,
        };
      },
    },
    bankMatchSuggestionRejection: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.merchant_id, SHOP);
        return opts.rejection ?? null;
      },
      create: async ({ data }: any) => {
        calls.steps.push('reject');
        calls.created.push(data);
        return { id: LINK, created_at: new Date(1000), ...data };
      },
    },
    bankReferenceMatch: {
      create: async ({ data }: any) => {
        if (opts.duplicate) {
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 'x',
          });
        }
        calls.steps.push('link');
        calls.created.push(data);
        return { id: LINK, created_at: new Date(1000), ...data };
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        calls.steps.push('audit');
        calls.audits.push(data);
      },
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, _actor: unknown, perms: string[]) => {
      calls.steps.push('authorize');
      assert.deepEqual(perms, [ALLOCATE_PERMISSION]);
      if (opts.deny) throw new CanonicalApiException(403, 'FORBIDDEN', 'no');
    },
  };
  const service = new SuggestionDecisionService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls };
}

async function rejects(p: Promise<unknown>, status: number, code: string, field?: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    const body = e.getResponse() as { error: { code: string; fields?: Array<{ field: string }> } };
    assert.equal(e.getStatus(), status);
    assert.equal(body.error.code, code);
    if (field) assert.equal(body.error.fields?.[0].field, field);
    return true;
  });
}

test('AC-BNK-02-07 confirming a current suggestion creates one SUGGESTED link with an ids-only audit', async () => {
  const { service, calls } = fakeDb();
  const data = await service.decide(actor, IMPORT, confirm, CORR);
  assert.deepEqual(calls.steps, ['lock', 'authorize', 'batches', 'link', 'audit']);
  assert.deepEqual(calls.created[0], {
    merchant_id: SHOP,
    transaction_id: 'FT-SECRET-1',
    batch_ref: 'GHN-B-7',
    match_kind: 'SUGGESTED',
    matched_by: USER,
    bank_line_id: LINE,
    carrier_account_id: ACC,
    carrier_statement_import_id: CSI,
  });
  assert.equal(calls.audits[0].action, 'bank_reference_match.suggestion_confirmed');
  assert.equal(calls.audits[0].reason, `correlation_id:${CORR}`);
  const audit = JSON.stringify(calls.audits[0]);
  assert.ok(!audit.includes('FT-SECRET-1') && !audit.includes('GHN-B-7'), 'ids only');
  assert.equal(data.decision, 'CONFIRM');
  assert.equal(data.replayed, false);
  assert.equal(data.match_id, LINK);
  assert.equal(data.rejection_id, null);
});

test('AC-BNK-02-08 rejecting a current suggestion stores the reason with an ids-only audit', async () => {
  const { service, calls } = fakeDb();
  const data = await service.decide(actor, IMPORT, reject, CORR);
  assert.deepEqual(calls.steps, ['lock', 'authorize', 'batches', 'reject', 'audit']);
  assert.equal(calls.created[0].reason_code, 'WRONG_PAYER');
  assert.equal(calls.created[0].bank_line_id, LINE);
  assert.equal(calls.audits[0].action, 'bank_match_suggestion.rejected');
  assert.deepEqual(calls.audits[0].new_value, {
    bank_line_id: LINE,
    carrier_account_id: ACC,
    carrier_statement_import_id: CSI,
    reason_code: 'WRONG_PAYER',
  });
  assert.equal(data.decision, 'REJECT');
  assert.equal(data.reason_code, 'WRONG_PAYER');
  assert.equal(data.match_id, null);
});

test('AC-BNK-02-09 a replay writes nothing; a conflicting or stale decision is 409', async () => {
  const link = {
    id: LINK,
    match_kind: 'SUGGESTED',
    carrier_account_id: ACC,
    carrier_statement_import_id: CSI,
    batch_ref: 'GHN-B-7',
    matched_by: USER,
    created_at: new Date(0),
  };
  const replay = fakeDb({ line: { reference_match: link } });
  const again = await replay.service.decide(actor, IMPORT, confirm, CORR);
  assert.equal(again.replayed, true);
  assert.equal(again.match_id, LINK);
  assert.deepEqual(replay.calls.steps, ['lock', 'authorize']);
  const exact = { reference_match: { ...link, match_kind: 'EXACT_REFERENCE' } };
  await rejects(
    fakeDb({ line: exact }).service.decide(actor, IMPORT, confirm, CORR),
    409,
    'LINE_ALREADY_LINKED'
  );
  await rejects(
    fakeDb({ line: { reference_match: link } }).service.decide(actor, IMPORT, reject, CORR),
    409,
    'LINE_ALREADY_LINKED'
  );
  const stored = {
    id: LINK,
    carrier_statement_import_id: CSI,
    reason_code: 'WRONG_PAYER',
    rejected_by: USER,
    created_at: new Date(0),
  };
  const rejReplay = fakeDb({ rejection: stored });
  assert.equal((await rejReplay.service.decide(actor, IMPORT, reject, CORR)).replayed, true);
  assert.deepEqual(rejReplay.calls.audits, []);
  await rejects(
    fakeDb({ rejection: stored }).service.decide(
      actor,
      IMPORT,
      { ...reject, reason_code: 'OTHER' },
      CORR
    ),
    409,
    'SUGGESTION_REJECTED'
  );
  await rejects(
    fakeDb({ rejection: stored }).service.decide(actor, IMPORT, confirm, CORR),
    409,
    'SUGGESTION_REJECTED'
  );
  // A newer revision changed the net, or the reference is unknown: no current candidate.
  await rejects(
    fakeDb({ batches: [] }).service.decide(actor, IMPORT, confirm, CORR),
    409,
    'SUGGESTION_NOT_AVAILABLE'
  );
  // The exact-reference batch belongs to FEAT-BNK-01 and is never a suggestion.
  await rejects(
    fakeDb({ line: { transfer_reference: 'GHN-B-7' } }).service.decide(
      actor,
      IMPORT,
      confirm,
      CORR
    ),
    409,
    'SUGGESTION_NOT_AVAILABLE'
  );
  await assert.rejects(
    fakeDb({ duplicate: true }).service.decide(actor, IMPORT, confirm, CORR),
    (e: unknown) => {
      assert.ok(e instanceof CanonicalApiException);
      assert.equal(e.getStatus(), 409);
      assert.equal((e.getResponse() as { error: { retryable: boolean } }).error.retryable, true);
      return true;
    }
  );
});

test('AC-BNK-02-10 lock first, then grant, session, import, line and scope; nothing written', async () => {
  const denied = fakeDb({ deny: true });
  await rejects(denied.service.decide(actor, IMPORT, confirm, CORR), 403, 'FORBIDDEN');
  assert.deepEqual(denied.calls.steps, ['lock', 'authorize']);
  const expired = { expires_at: new Date(Date.now() - 1) };
  await rejects(
    fakeDb({ session: expired }).service.decide(actor, IMPORT, confirm, CORR),
    401,
    'SESSION_INVALID'
  );
  await rejects(
    fakeDb().service.decide(actor, 'invalid', confirm, CORR),
    404,
    'RESOURCE_NOT_FOUND',
    'import_id'
  );
  await rejects(
    fakeDb({ importStatus: null }).service.decide(actor, IMPORT, confirm, CORR),
    404,
    'RESOURCE_NOT_FOUND',
    'import_id'
  );
  await rejects(
    fakeDb({ importStatus: 'BLOCKED' }).service.decide(actor, IMPORT, confirm, CORR),
    409,
    'IMPORT_NOT_STAGED'
  );
  await rejects(
    fakeDb({ line: null }).service.decide(actor, IMPORT, confirm, CORR),
    404,
    'RESOURCE_NOT_FOUND',
    'transaction_id'
  );
  const outside = fakeDb({ account: false });
  await rejects(
    outside.service.decide(actor, IMPORT, confirm, CORR),
    404,
    'RESOURCE_NOT_FOUND',
    'carrier_account_id'
  );
  assert.ok(!outside.calls.steps.includes('batches'), 'an out-of-scope account is never read');
});

test('AC-BNK-02-11 strict body, named fields only, read after the shop check; %FF is rewritten', async () => {
  assert.deepEqual(decisionInput({ ...confirm, reason_code: undefined }), confirm);
  assert.deepEqual(decisionInput(reject), reject);
  const fieldsOf = (body: unknown) => {
    try {
      decisionInput(body);
    } catch (e) {
      assert.ok(e instanceof CanonicalApiException);
      assert.equal(e.getStatus(), 400);
      const text = JSON.stringify(e.getResponse());
      assert.ok(!text.includes('SECRET'), 'the submitted value is never echoed');
      return (e.getResponse() as { error: { fields: Array<{ field: string; code: string }> } })
        .error.fields;
    }
    assert.fail('accepted');
  };
  const base = { transaction_id: 'FT-1', carrier_account_id: ACC, batch_ref: 'B-1' };
  assert.deepEqual(fieldsOf({ ...base, decision: 'CONFIRM', reason_code: 'OTHER' }), [
    { field: 'reason_code', code: 'NOT_ALLOWED', message: 'Xác nhận không kèm lý do' },
  ]);
  assert.equal(fieldsOf({ ...base, decision: 'REJECT' })[0].code, 'REQUIRED');
  assert.equal(fieldsOf({ ...base, decision: 'MAYBE' })[0].field, 'decision');
  assert.equal(
    fieldsOf({ ...base, decision: 'CONFIRM', extra: 'SECRET' })[0].code,
    'UNKNOWN_FIELD'
  );
  assert.equal(
    fieldsOf({ ...base, decision: 'CONFIRM', carrier_account_id: 'SECRET' })[0].field,
    'carrier_account_id'
  );
  assert.equal(
    fieldsOf({ ...base, decision: 'CONFIRM', batch_ref: 'x'.repeat(65) })[0].field,
    'batch_ref'
  );
  assert.equal(fieldsOf([])[0].code, 'INVALID_TYPE');

  const target = '/api/v1/bank-statements/imports/%FF/match-suggestions/decisions';
  assert.equal(
    rewriteDecisionPath(target),
    '/api/v1/bank-statements/imports/invalid/match-suggestions/decisions'
  );
  assert.equal(
    rewriteDecisionPath(
      `/api/v1/bank-statements/imports/${IMPORT}/match-suggestions/decisions`
    ).includes(IMPORT),
    true
  );
  let use: ((req: any, res: unknown, next: () => void) => void) | undefined;
  registerDecisionBodyParser({ use: (fn: typeof use) => (use = fn) });
  const req = {
    method: 'POST',
    url: target,
    headers: { 'content-type': 'application/json', 'content-length': '20' },
  } as unknown as BankBodyRequest;
  use!(req, {}, () => undefined);
  assert.equal(req.url, '/api/v1/bank-statements/imports/invalid/match-suggestions/decisions');
  assert.ok(req.bankStatementBody, 'set aside unread');
  assert.equal(req.headers['content-length'], undefined);

  // A session without its own shop is 403 before the body is read or the service runs.
  let decided = false;
  const controller = new BankMatchSuggestionsController(
    {} as never,
    { decide: async () => (decided = true) } as never
  );
  await rejects(
    controller.decide(
      { actorContext: { userId: USER }, bankStatementBody: {} } as never,
      IMPORT,
      {} as never
    ),
    403,
    'FORBIDDEN'
  );
  assert.equal(decided, false);
});
