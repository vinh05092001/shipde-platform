import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { moneyLevelsInput, parseCaseMoneyBody } from './case-money';
import { FindingCasesController } from './finding-cases.controller';
import { FindingCasesService } from './finding-cases.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const AUDIT = 'reconciliation:run_review_audit';
const CLAIM = 'claim:verify_submit';
const DAY = 24 * 3600 * 1000;
const JSON_TYPE = 'application/json';

type Row = Record<string, unknown>;
type Options = {
  permissions?: string[];
  wh?: string;
  status?: string;
  noCase?: boolean;
  missUpdate?: boolean;
};

/** One shop: an ACCOUNTANT granted WH_A only, one finding at `wh` and its open case. */
function fixture(o: Options = {}) {
  const audits: Row[] = [];
  const updates: Row[] = [];
  const locks: unknown[] = [];
  const stored: Row = {
    id: 'case-1',
    discrepancy_id: FINDING,
    status: o.status ?? 'SUSPECTED',
    suspected_vnd: 125000n,
    verified_vnd: null,
    accepted_vnd: 90000n,
    received_vnd: null,
    opened_by: USER,
    opened_at: new Date(0),
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({ where }: { where: { OR: Array<Record<string, { in: string[] }>> } }) =>
    rows.filter((r) =>
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
    );
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + DAY),
        last_active_at: new Date(),
      }),
    },
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: [WH_A],
      }),
    },
    warehouse: { findMany },
    branch: { findMany },
    discrepancy: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === FINDING && where.merchant_id === SHOP
          ? {
              id: FINDING,
              type: 'D5_COD_MISMATCH',
              status: 'OPEN',
              tracking_code: 'GHN1',
              shipment_id: USER,
              amount: 125000n,
              branch_id: null,
              warehouse_id: o.wh ?? WH_A,
            }
          : null,
    },
    findingCase: {
      findFirst: async () => (o.noCase ? null : { ...stored }),
      update: async ({
        where,
        data,
      }: {
        where: { id: string; merchant_id: string };
        data: Row;
      }) => {
        updates.push({ where, data });
        if (o.missUpdate || where.id !== stored.id || where.merchant_id !== SHOP) {
          throw new Prisma.PrismaClientKnownRequestError('record not found', {
            code: 'P2025',
            clientVersion: 'test',
          });
        }
        Object.assign(stored, data);
        return { ...stored };
      },
    },
    auditLog: { create: async ({ data }: { data: Row }) => void audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (...args: unknown[]) => void locks.push(args),
    getActorPermissions: async () => o.permissions ?? [AUDIT, CLAIM],
  };
  const service = new FindingCasesService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, audits, updates, locks };
}

async function failure(run: Promise<unknown> | (() => unknown)): Promise<Row> {
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: Row };
    return { status: err.getStatus(), ...body.error };
  }
  return assert.fail('expected a canonical error');
}

const parse = (text: string, type: string | undefined = JSON_TYPE) =>
  parseCaseMoneyBody(type, Buffer.from(text, 'utf8'));

test('AC-CAS-02-01 each named level is recorded on its own; the others are unchanged', async () => {
  const f = fixture();
  const view = await f.service.recordMoney(f.actor, FINDING, { verified_vnd: 120000n });
  assert.equal(view.suspected_vnd, 125000);
  assert.equal(view.verified_vnd, 120000);
  assert.equal(view.accepted_vnd, 90000);
  assert.equal(view.received_vnd, null);
  assert.deepEqual(f.updates, [
    { where: { id: 'case-1', merchant_id: SHOP }, data: { verified_vnd: 120000n } },
  ]);
  assert.equal(f.locks.length, 1);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'finding_case.money_recorded');
  assert.deepEqual(f.audits[0].old_value, { finding_id: FINDING, verified_vnd: null });
  assert.deepEqual(f.audits[0].new_value, { finding_id: FINDING, verified_vnd: 120000 });
});

test('a missed tenant-scoped money update returns CASE_NOT_OPENED without audit', async () => {
  const missed = fixture({ missUpdate: true });
  const absent = fixture({ noCase: true });
  const data = { verified_vnd: 120000n };
  const expected = await failure(absent.service.recordMoney(absent.actor, FINDING, data));
  assert.deepEqual([expected.status, expected.code], [404, 'CASE_NOT_OPENED']);
  assert.deepEqual(
    await failure(missed.service.recordMoney(missed.actor, FINDING, data)),
    expected
  );
  assert.deepEqual(missed.updates, [{ where: { id: 'case-1', merchant_id: SHOP }, data }]);
  assert.deepEqual(missed.audits, []);
});

test('AC-CAS-02-02 an unchanged level writes nothing; only changed levels are audited', async () => {
  const f = fixture();
  const same = await f.service.recordMoney(f.actor, FINDING, { accepted_vnd: 90000n });
  assert.equal(same.accepted_vnd, 90000);
  assert.equal(f.updates.length + f.audits.length, 0);
  await f.service.recordMoney(f.actor, FINDING, { accepted_vnd: 90000n, verified_vnd: 0n });
  assert.deepEqual(f.updates[0].data, { verified_vnd: 0n });
  assert.deepEqual(f.audits[0].new_value, { finding_id: FINDING, verified_vnd: 0 });
});

test('AC-CAS-02-03 closed case, missing case, out of scope and missing permission', async () => {
  for (const status of ['DISMISSED', 'CLOSED_RECOVERED', 'CLOSED_UNRECOVERED']) {
    const f = fixture({ status });
    const err = await failure(f.service.recordMoney(f.actor, FINDING, { accepted_vnd: 1n }));
    assert.equal(err.status, 409);
    assert.equal(err.code, 'CASE_CLOSED');
    assert.equal(f.updates.length + f.audits.length, 0);
  }
  const none = fixture({ noCase: true });
  assert.equal(
    (await failure(none.service.recordMoney(none.actor, FINDING, { verified_vnd: 1n }))).code,
    'CASE_NOT_OPENED'
  );
  const hidden = fixture({ wh: WH_B });
  for (const id of [FINDING, 'not-a-uuid', WH_A]) {
    const err = await failure(hidden.service.recordMoney(hidden.actor, id, { verified_vnd: 1n }));
    assert.deepEqual([err.status, err.code], [404, 'RESOURCE_NOT_FOUND']);
  }
  const reader = fixture({ permissions: [AUDIT] });
  const err = await failure(
    reader.service.recordMoney(reader.actor, FINDING, { verified_vnd: 1n })
  );
  assert.deepEqual([err.status, err.code], [403, 'FORBIDDEN']);
  assert.equal(reader.updates.length + hidden.updates.length, 0);
});

test('AC-CAS-02-04 the body is strict JSON with integer literals and no repeated key', async () => {
  assert.deepEqual(parse('{"verified_vnd":120000,"accepted_vnd":0}'), {
    verified_vnd: 120000,
    accepted_vnd: 0,
  });
  assert.deepEqual(moneyLevelsInput(parse('{"accepted_vnd":9007199254740991}')), {
    accepted_vnd: 9007199254740991n,
  });
  for (const text of ['', '{"verified_vnd":1,"verified_vnd":2}', '{"verified_vnd":', '[1'])
    assert.throws(() => parse(text), Error, `body ${JSON.stringify(text)}`);
  assert.throws(() => parse('{"verified_vnd":1}', 'text/plain'));
  assert.throws(() => parseCaseMoneyBody(undefined, Buffer.from('{"verified_vnd":1}')));
  assert.throws(() => parseCaseMoneyBody(JSON_TYPE, Buffer.from([0x7b, 0xff, 0x7d])));
  for (const literal of ['1.0', '1e3', '1.5', '-1', '9007199254740992', '"1"', 'null', 'true']) {
    const e = await failure(() => moneyLevelsInput(parse(`{"verified_vnd":${literal}}`)));
    assert.equal(e.status, 400, literal);
    assert.deepEqual(e.fields, [
      { field: 'verified_vnd', code: 'INVALID_AMOUNT', message: 'Cần số nguyên VND không âm' },
    ]);
  }
});

test('AC-CAS-02-04 only the recordable levels; unknown keys are not echoed', async () => {
  for (const body of [{}, [], null, 'x', 5]) {
    const err = await failure(() => moneyLevelsInput(body));
    assert.equal(err.status, 400);
  }
  const err = await failure(() =>
    moneyLevelsInput(parse('{"suspected_vnd":1,"0912345678":2,"verified_vnd":3}'))
  );
  assert.equal(err.code, 'VALIDATION_ERROR');
  assert.deepEqual(err.fields, [
    { field: 'body', code: 'NOT_ALLOWED', message: 'Có trường không được ghi' },
  ]);
  assert.doesNotMatch(JSON.stringify(err), /0912345678|suspected/);
});

test('AC-CAS-02-05 BR-BNK-04 received_vnd cannot be recorded without bank/payment evidence', async () => {
  for (const text of ['{"received_vnd":5000}', '{"verified_vnd":1,"received_vnd":0}']) {
    const err = await failure(() => moneyLevelsInput(parse(text)));
    assert.deepEqual([err.status, err.code], [400, 'VALIDATION_ERROR'], text);
    assert.deepEqual(err.fields, [
      {
        field: 'received_vnd',
        code: 'EVIDENCE_REQUIRED',
        message: 'Số tiền đã nhận cần chứng từ ngân hàng/thanh toán',
      },
    ]);
  }
  // The service never writes a level it does not record, even if a caller passes one.
  const f = fixture();
  await f.service.recordMoney(f.actor, FINDING, { received_vnd: 5000n } as never);
  assert.equal(f.updates.length + f.audits.length, 0);
});

test('AC-CAS-02-03 D4 a refused body is raised only after the shop check: 403 before 400/413', async () => {
  let calls = 0;
  const cases = { recordMoney: async () => void calls++ };
  const controller = new FindingCasesController(cases as never);
  const res = {} as never;
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  for (const reason of ['INVALID_JSON', 'TOO_LONG'] as const) {
    // A session without a shop (or another shop) gets 403 even though its body was refused.
    for (const req of [
      { caseMoneyBodyError: reason, actorContext: { ...actor, merchantId: undefined } },
      { caseMoneyBodyError: reason, actorContext: actor, merchantId: WH_A },
    ])
      assert.equal((await failure(controller.money(req as never, res, FINDING))).status, 403);
    const err = await failure(
      controller.money(
        { caseMoneyBodyError: reason, actorContext: actor, merchantId: SHOP } as never,
        res,
        FINDING
      )
    );
    assert.equal(err.status, reason === 'TOO_LONG' ? 413 : 400);
    assert.deepEqual(
      (err.fields as Row[]).map((f) => f.code),
      [reason]
    );
  }
  assert.equal(calls, 0);
});
