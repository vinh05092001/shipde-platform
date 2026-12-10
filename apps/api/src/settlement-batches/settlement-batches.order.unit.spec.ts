import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerPeriodBodyParser } from '../settlement-periods/period-body-parser';
import { SettlementPeriodsController } from '../settlement-periods/settlement-periods.controller';
import { SettlementBatchesController } from './settlement-batches.controller';
import { SettlementBatchesService } from './settlement-batches.service';

const PERIOD = '11111111-1111-4111-8111-111111111111';
const BATCH = '22222222-2222-4222-8222-222222222222';

/** Runs the /audit-periods body reader on a fake request; resolves once it calls next or answers. */
function readThrough(text: string, method = 'POST') {
  let middleware: (req: any, res: any, next: () => void) => void = () => {};
  registerPeriodBodyParser({ use: (_path: string, fn: typeof middleware) => (middleware = fn) });
  const req = Object.assign(new EventEmitter(), {
    method,
    url: `/${PERIOD}/settlement-batches/${BATCH}/bank-match`,
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(text)),
    } as Record<string, string>,
    readableEnded: false,
    resume() {},
  });
  return new Promise<{ req: typeof req; answered: number | null }>((resolve) => {
    const res = {
      statusCode: 0,
      headersSent: false,
      setHeader() {},
      end() {
        resolve({ req, answered: res.statusCode });
      },
    };
    middleware(req, res, () => resolve({ req, answered: null }));
    req.emit('data', Buffer.from(text));
    // As in node:stream, `readableEnded` is already true while 'end' listeners run.
    req.readableEnded = true;
    req.emit('end');
  });
}

async function statusOf(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return { status: err.getStatus(), code: err.code };
  }
  return { status: 0, code: '' };
}

const res = { setHeader() {}, end() {} } as never;

test('AC-BAT-02-05 a session without a shop is 403 before a malformed body is judged (D5)', async () => {
  const unused = {} as SettlementBatchesService;
  const batches = new SettlementBatchesController(unused);
  for (const text of ['{"received_amount_vnd":1e3}', '{"a":1,"a":2}', '{oops']) {
    const { req, answered } = await readThrough(text);
    // The reader leaves the decision to the route: no answer yet, no parsed body.
    assert.equal(answered, null, text);
    assert.equal((req as { body?: unknown }).body, undefined);
    const shopless = Object.assign(req, { actorContext: { userId: 'u1', merchantId: null } });
    const run = (fn: () => Promise<unknown>) => statusOf(fn);
    assert.deepEqual(await run(() => batches.bankMatch(shopless as never, res, PERIOD, BATCH)), {
      status: 403,
      code: 'FORBIDDEN',
    });
    assert.deepEqual(
      await run(() => batches.carrierTransfer(shopless as never, res, PERIOD, BATCH)),
      { status: 403, code: 'FORBIDDEN' }
    );
    assert.deepEqual(await run(() => batches.create(shopless as never, res, PERIOD)), {
      status: 403,
      code: 'FORBIDDEN',
    });
    // FEAT-BAT-01 D6 states the same order for the period create.
    const periods = new SettlementPeriodsController({} as never, {} as never);
    assert.deepEqual(await run(() => periods.create(shopless as never, res, undefined)), {
      status: 403,
      code: 'FORBIDDEN',
    });
    // With a shop, the deferred problem is still the canonical 400 before any service call.
    const shop = Object.assign(req, { actorContext: { userId: 'u1', merchantId: PERIOD } });
    assert.deepEqual(await run(() => batches.bankMatch(shop as never, res, PERIOD, BATCH)), {
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  }
  const ok = await readThrough('{"received_amount_vnd":5}');
  assert.equal(ok.answered, null);
  assert.deepEqual((ok.req as { body?: unknown }).body, { received_amount_vnd: 5 });
});

function serviceWith(periodStatus: string) {
  const writes: string[] = [];
  const tx = {
    // The shop owner: every carrier account is inside the grants (D10).
    user: { findFirst: async () => ({ role: 'OWNER', custom_role_id: null }) },
    auditPeriod: { findFirst: async () => ({ id: PERIOD }) },
    $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join('?');
      if (sql.includes('FROM audit_periods'))
        return Promise.resolve([{ carrier_account_id: PERIOD, status: periodStatus }]);
      // The batch is not in this period.
      return Promise.resolve([]);
    },
    settlementBatch: {
      update: () => writes.push('update'),
      findFirstOrThrow: () => assert.fail('no batch to read'),
    },
    auditLog: { create: () => writes.push('audit') },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      permSet: new Set([
        'reconciliation:import_settlement_bank',
        'reconciliation:allocate_bank_receipt',
      ]),
    }),
  };
  return { service: new SettlementBatchesService(db as never, rbac as never), writes };
}

test('AC-BAT-02-04 a wrong-period batch id is the canonical 404 even in a closed period', async () => {
  const actor = { userId: 'u1', merchantId: PERIOD } as never;
  for (const status of ['CLOSED', 'OPEN']) {
    const { service, writes } = serviceWith(status);
    const day = new Date('2026-11-07T00:00:00Z');
    assert.deepEqual(
      await statusOf(() => service.reportTransfer(actor, PERIOD, BATCH, day, 'c')),
      { status: 404, code: 'NOT_FOUND' },
      status
    );
    assert.deepEqual(
      await statusOf(() =>
        service.recordBankMatch(
          actor,
          PERIOD,
          BATCH,
          { received_amount_vnd: 5, reason: 'fixture', expected_version: 0 },
          'c'
        )
      ),
      { status: 404, code: 'NOT_FOUND' },
      status
    );
    assert.deepEqual(writes, []);
  }
});
