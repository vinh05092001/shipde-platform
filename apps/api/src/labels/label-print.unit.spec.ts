import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { bodyError, registerLabelPrintBodyParser } from './label-print-body-parser';
import { LabelPrintController } from './label-print.controller';
import { LabelPrintService } from './label-print.service';

const SHOP = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';
const USER = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b';
const S1 = '2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c';
const S2 = '2d2d2d2d-2d2d-4d2d-8d2d-2d2d2d2d2d2d';
const HIDDEN = '2e2e2e2e-2e2e-4e2e-8e2e-2e2e2e2e2e2e';
const VOID = '2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f';
const WH_A = '3a3a3a3a-3a3a-4a3a-8a3a-3a3a3a3a3a3a';
const WH_B = '3b3b3b3b-3b3b-4b3b-8b3b-3b3b3b3b3b3b';
const CID = '3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c';
const NOW = new Date('2026-12-03T10:00:00Z');

type Row = { shipment_id: string; print_number: number; paper_size: string };
type Audit = { action: string; entity_id: string; new_value: Record<string, unknown> };
/**
 * `abort`: every snapshot attempt fails with this serialization error (P2034 or 40001).
 * `script`: attempt n fails with script[n - 1] (undefined runs the snapshot), then attempts run.
 */
type Opts = {
  permissions?: string[];
  paper?: string;
  taken?: number;
  abort?: Error;
  script?: Array<Error | undefined>;
  /** FEAT-LBL-03: a void recorded for S2's current waybill, with this reason. */
  switched?: string;
};

/** One shop: a WAREHOUSE user granted WH_A; S1, S2 and VOID (cancelled) there, HIDDEN at WH_B. */
function fixture(opts: Opts = {}) {
  const permissions = opts.permissions ?? ['shipment:print_handover'];
  const prints: Row[] = [];
  const audits: Audit[] = [];
  const denials: Audit[] = [];
  const reads: string[] = [];
  let taken = opts.taken ?? 0;
  const user = { store_scopes: ['*'], warehouse_scopes: [WH_A] };
  const shops = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({ where }: { where: { OR: Array<{ id?: { in: string[] } }> } }) =>
    shops.filter((row) => where.OR.some((c) => c.id?.in.includes(row.id)));
  const shipmentAt = (id: string) => ({ [S1]: WH_A, [S2]: WH_A, [VOID]: WH_A, [HIDDEN]: WH_B })[id];
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findFirst: async () => user },
    warehouse: {
      findMany,
      findFirst: async () => ({
        name: 'Kho HN',
        contact_name: 'Chị B',
        contact_phone: '0987654321',
        address_line: '1 Phố Huế',
        ward: null,
        district: 'Hai Bà Trưng',
        city: 'Hà Nội',
        printer_paper_size: opts.paper ?? 'A5',
        printer_dpi: 300,
        printer_name: 'Xprinter',
      }),
    },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        reads.push(where.id);
        const wh = where.merchant_id === SHOP && shipmentAt(where.id);
        if (!wh) return null;
        return {
          id: where.id,
          order_id: USER,
          order_code: 'DH-1',
          carrier_code: 'GHN',
          tracking_code: `GHN${where.id.slice(0, 4)}`,
          current_status: where.id === VOID ? 'CANCELLED' : 'PICKING',
          declared_weight_g: 500,
          cod_amount: 1000n,
          created_at: NOW,
          branch_id: null,
          warehouse_id: wh,
        };
      },
    },
    shipmentEvent: { findFirst: async () => null },
    shipmentLabelVoid: {
      findMany: async ({ where }: { where: { merchant_id: string; shipment_id: string } }) =>
        opts.switched && where.merchant_id === SHOP && where.shipment_id === S2
          ? [{ carrier_code: 'GHN', tracking_code: `GHN${S2.slice(0, 4)}`, reason: opts.switched }]
          : [],
    },
    order: {
      findFirst: async () => ({
        recipient_name: 'Nguyễn Văn A',
        recipient_phone: '0912345678',
        recipient_address: '12 Lê Lợi',
        recipient_ward: null,
        recipient_district: 'Quận 1',
        recipient_province: 'Hồ Chí Minh',
      }),
    },
    $queryRaw: async () => [{ now: NOW }],
    shipmentLabelPrint: {
      groupBy: async ({ where }: { where: { shipment_id: { in: string[] } } }) =>
        where.shipment_id.in.map((shipment_id) => ({
          shipment_id,
          _max: {
            print_number:
              Math.max(
                0,
                ...prints.filter((r) => r.shipment_id === shipment_id).map((r) => r.print_number)
              ) || null,
          },
        })),
      createMany: async ({ data }: { data: Row[] }) => {
        // A concurrent print committed the same number first (unique index).
        if (taken-- > 0)
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'x',
          });
        prints.push(...data);
      },
    },
    auditLog: { createMany: async ({ data }: { data: Audit[] }) => void audits.push(...data) },
  };
  let attempts = 0;
  const db = {
    extended: {
      $transaction: async (run: (t: unknown) => unknown) => {
        attempts++;
        if (opts.abort) throw opts.abort;
        const scripted = opts.script?.[attempts - 1];
        if (scripted) throw scripted;
        return run(tx);
      },
    },
    auditLog: { create: async ({ data }: { data: Audit }) => void denials.push(data) },
  };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: unknown) => ({
      actorSnapshot: actor,
      permSet: new Set(permissions),
    }),
  };
  const service = new LabelPrintService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE' as const, sessionId: 's1' };
  const print = (body: unknown, cid = CID) => service.print(actor as never, body, cid);
  return { print, prints, audits, denials, reads, attempts: () => attempts };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as {
      error: { code: string; retryable: boolean; fields?: Array<{ field: string; code: string }> };
    };
    const { code, retryable, fields = [] } = body.error;
    return {
      status: err.getStatus(),
      code,
      retryable,
      fields: fields.map((f) => `${f.field}:${f.code}`),
    };
  }
  assert.fail('expected a refusal');
}

test('AC-LBL-02-01 a first print is number 1, the next is a reprint; each is audited', async () => {
  const f = fixture();
  const first = await f.print({ shipment_ids: [S1] });
  assert.equal(first.printed_at, NOW.toISOString());
  const [item] = first.items;
  assert.deepEqual(
    [item.print_number, item.reprint, item.paper_size, item.paper_size_source, item.dpi],
    [1, false, 'A5', 'WAREHOUSE', 300]
  );
  assert.equal(item.printer_name, 'Xprinter');
  assert.equal(item.label.barcode.value, item.label.tracking_code);
  assert.equal(item.label.recipient.phone, '091****678');
  const again = await f.print({ shipment_ids: [S1.toUpperCase()] }, 'not-a-uuid 0912345678');
  assert.deepEqual([again.items[0].print_number, again.items[0].reprint], [2, true]);
  assert.deepEqual(
    f.audits.map((a) => [a.action, a.entity_id, a.new_value.print_number]),
    [
      ['LABEL_PRINTED', S1, 1],
      ['LABEL_REPRINTED', S1, 2],
    ]
  );
  assert.equal(f.audits[0].new_value.correlation_id, CID);
  // A client-chosen correlation id that is not a UUID is never stored.
  assert.equal('correlation_id' in f.audits[1].new_value, false);
  assert.doesNotMatch(JSON.stringify(f.audits), /0912345678|Lê Lợi|Xprinter/);
});

test('AC-LBL-02-02 a bulk print keeps request order and applies the requested paper size', async () => {
  const f = fixture({ paper: 'LETTER' });
  const out = await f.print({ shipment_ids: [S2, S1], paper_size: 'K80' });
  assert.deepEqual(
    out.items.map((i) => [i.shipment_id, i.paper_size, i.paper_size_source]),
    [
      [S2, 'K80', 'REQUEST'],
      [S1, 'K80', 'REQUEST'],
    ]
  );
  // Rows are written in shipment id order; every audit row records the batch size.
  assert.deepEqual(f.prints.map((r) => r.shipment_id).join(), `${S1},${S2}`);
  assert.deepEqual(f.audits.map((a) => a.new_value.batch_size).join(), '2,2');
  // A stored default outside the supported sizes falls back to A6.
  const fallback = await fixture({ paper: 'LETTER' }).print({ shipment_ids: [S1] });
  const [fb] = fallback.items;
  assert.deepEqual([fb.paper_size, fb.paper_size_source], ['A6', 'DEFAULT']);
});

test('AC-LBL-02-03 one unprintable shipment refuses the whole request and records nothing', async () => {
  const hidden = fixture();
  const missing = await failure(hidden.print({ shipment_ids: [S1, HIDDEN, S2] }));
  assert.deepEqual(
    [missing.status, missing.code, missing.fields],
    [404, 'RESOURCE_NOT_FOUND', ['shipment_ids[1]:NOT_FOUND']]
  );
  assert.deepEqual(
    hidden.denials.map((d) => [d.action, d.entity_id]),
    [['LABEL_PRINT_DENIED', HIDDEN]]
  );
  assert.deepEqual(hidden.reads, [S1, HIDDEN]);
  const voided = fixture();
  const cancelled = await failure(voided.print({ shipment_ids: [S1, VOID] }));
  assert.deepEqual(
    [cancelled.status, cancelled.code, cancelled.fields],
    [409, 'LABEL_NOT_AVAILABLE', ['shipment_ids[1].status:CANCELLED']]
  );
  for (const f of [hidden, voided]) {
    assert.deepEqual(f.prints, []);
    assert.deepEqual(f.audits, []);
  }
});

test('AC-LBL-02-04 the body is checked strictly and never echoed', async () => {
  const ids = (n: number) =>
    Array.from(
      { length: n },
      (_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`
    );
  const cases: Array<[unknown, string[]]> = [
    [null, ['body:REQUIRED']],
    [[S1], ['body:REQUIRED']],
    [{ shipment_ids: [S1], merchant_id: SHOP }, ['body:UNKNOWN_FIELD']],
    [{ shipment_ids: [] }, ['shipment_ids:INVALID_LENGTH']],
    [{ shipment_ids: ids(51) }, ['shipment_ids:INVALID_LENGTH']],
    [{ shipment_ids: S1 }, ['shipment_ids:INVALID_LENGTH']],
    [
      { shipment_ids: [S1, 'x', S1.toUpperCase()] },
      ['shipment_ids[1]:INVALID_FORMAT', 'shipment_ids[2]:DUPLICATE'],
    ],
    [{ shipment_ids: [S1], paper_size: 'a6' }, ['paper_size:INVALID_ENUM']],
    [{ shipment_ids: [S1], paper_size: null }, ['paper_size:INVALID_ENUM']],
  ];
  for (const [body, fields] of cases) {
    const f = fixture();
    const out = await failure(f.print(body));
    assert.deepEqual([out.status, out.code, out.fields], [400, 'VALIDATION_ERROR', fields]);
    assert.deepEqual(f.reads, []);
  }
});

test('AC-LBL-02-05 permission is decided in the snapshot before any shipment is read', async () => {
  const f = fixture({ permissions: ['order:view'] });
  const out = await failure(f.print({ shipment_ids: [S1] }));
  assert.deepEqual([out.status, out.code], [403, 'FORBIDDEN']);
  assert.deepEqual(f.reads, []);
});

test('AC-LBL-02-05 a number taken by a concurrent print is retried, then refused as retryable', async () => {
  const once = fixture({ taken: 1 });
  const out = await once.print({ shipment_ids: [S1] });
  assert.equal(out.items[0].print_number, 1);
  assert.equal(once.prints.length, 1);
  const always = fixture({ taken: 3 });
  const busy = await failure(always.print({ shipment_ids: [S1] }));
  assert.deepEqual([busy.status, busy.code, busy.retryable], [409, 'PRINT_IN_PROGRESS', true]);
  assert.deepEqual(always.prints, []);
});

test('AC-LBL-02-05 a snapshot that keeps aborting on serialization is refused as retryable', async () => {
  const p2034 = new Prisma.PrismaClientKnownRequestError('conflict', {
    code: 'P2034',
    clientVersion: 'x',
  });
  const pg40001 = Object.assign(new Error('could not serialize access'), { code: '40001' });
  for (const abort of [p2034, pg40001]) {
    const f = fixture({ abort });
    const busy = await failure(f.print({ shipment_ids: [S1] }));
    assert.deepEqual([busy.status, busy.code, busy.retryable], [409, 'PRINT_IN_PROGRESS', true]);
    // One shared budget: the snapshot runs three times, never more.
    assert.equal(f.attempts(), 3);
    assert.deepEqual([f.prints, f.audits, f.denials], [[], [], []]);
  }
});

test('AC-LBL-02-05 serialization aborts and taken numbers share one three-attempt snapshot budget', async () => {
  const pg40001 = () => Object.assign(new Error('could not serialize access'), { code: '40001' });
  const p2002 = () =>
    new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' });
  const scripts = [
    [pg40001(), pg40001(), p2002()],
    [p2002(), pg40001(), pg40001()],
    [pg40001(), p2002(), pg40001()],
    [p2002(), p2002(), pg40001()],
  ];
  for (const script of scripts) {
    const f = fixture({ script });
    const busy = await failure(f.print({ shipment_ids: [S1] }));
    assert.deepEqual([busy.status, busy.code, busy.retryable], [409, 'PRINT_IN_PROGRESS', true]);
    // A fourth snapshot would commit the print after D4's budget is spent.
    assert.equal(f.attempts(), 3);
    assert.deepEqual([f.prints, f.audits, f.denials], [[], [], []]);
  }
  const third = fixture({ script: [pg40001(), p2002()] });
  const out = await third.print({ shipment_ids: [S1] });
  assert.equal(out.items[0].print_number, 1);
  assert.equal(third.attempts(), 3);
});

/**
 * Drives the route-scoped reader with a fake request. It never answers itself: it returns whether it
 * passed on, the status it answered (always 0), the error it recorded and the parsed body.
 */
async function parse(body: string, headers: Record<string, string> = {}) {
  let handler: (req: unknown, res: unknown, next: () => void) => void = () => {};
  registerLabelPrintBodyParser({ use: (fn: typeof handler) => (handler = fn) });
  const req = Object.assign(new EventEmitter(), {
    method: 'POST',
    url: '/api/v1/shipments/labels/print',
    headers: { 'content-type': 'application/json', ...headers } as Record<string, string>,
    resume() {},
  }) as EventEmitter & { body?: unknown; headers: Record<string, string> };
  let status = 0;
  let nexts = 0;
  const res = { writeHead: (s: number) => (status = s), end() {} };
  handler(req, res, () => nexts++);
  req.emit('data', Buffer.from(body));
  req.emit('end');
  await new Promise((resolve) => setImmediate(resolve));
  return { status, passed: nexts === 1, error: bodyError(req), body: req.body, req };
}

test('AC-LBL-02-04 malformed, duplicate-key, encoded and oversized bodies are recorded, not answered', async () => {
  const ok = await parse(`{"shipment_ids":["${S1}"]}`);
  assert.deepEqual([ok.passed, ok.error, ok.body], [true, undefined, { shipment_ids: [S1] }]);
  const cases: Array<[string, Record<string, string>, 400 | 413]> = [
    [`{"shipment_ids":["${S1}"],"shipment_ids":[]}`, {}, 400],
    ['{"shipment_ids":', {}, 400],
    ['{}', { 'content-encoding': 'gzip' }, 400],
    ['{}', { 'content-type': 'text/plain' }, 400],
    ['x'.repeat(9000), {}, 413],
    ['{}', { 'content-length': '9000' }, 413],
  ];
  for (const [body, headers, expected] of cases) {
    const r = await parse(body, headers);
    // D1: the reader only records; 401/403 from the guards and the shop check come first.
    assert.deepEqual([r.status, r.passed, r.error], [0, true, expected], body.slice(0, 20));
    assert.equal(r.body, undefined);
    if (expected === 413) {
      // No later parser sees a body to read, so none can answer before the guards.
      assert.equal(r.req.headers['content-length'], undefined);
      assert.equal(r.req.headers['transfer-encoding'], undefined);
    }
  }
});

test('AC-LBL-02-05 a recorded body error is answered only after the shop check, in the same envelope', async () => {
  let prints = 0;
  const controller = new LabelPrintController({
    print: async () => {
      prints++;
      return { items: [], printed_at: NOW.toISOString() };
    },
  } as never);
  for (const expected of [400, 413] as const) {
    const req = await parse(expected === 413 ? 'x'.repeat(9000) : '{', {
      'x-correlation-id': CID,
    });
    // A session without a shop: 403 before the body is judged.
    const noShop = Object.assign(req.req, {
      actorContext: { merchantId: null, userId: USER },
      merchantId: SHOP,
    });
    const refused = await failure(controller.print(noShop as never, {} as never, undefined));
    assert.deepEqual([refused.status, refused.code], [403, 'FORBIDDEN']);
    let status = 0;
    let headers: Record<string, string> = {};
    let text = '';
    const res = {
      writeHead: (s: number, h: Record<string, string>) => ((status = s), (headers = h)),
      end: (t: string) => (text = t),
    };
    const shop = Object.assign(req.req, { actorContext: { merchantId: SHOP, userId: USER } });
    await controller.print(shop as never, res as never, undefined);
    assert.equal(status, expected);
    assert.equal(headers['Cache-Control'], 'private, no-store');
    assert.deepEqual(JSON.parse(text), {
      error: {
        code: expected === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
        message: 'Nội dung yêu cầu không hợp lệ',
        retryable: false,
        fields: [{ field: 'body', code: expected === 413 ? 'TOO_LONG' : 'INVALID_JSON' }],
      },
      meta: { correlation_id: CID },
    });
  }
  assert.equal(prints, 0);
});

test('AC-LBL-03-06 a print or reprint of a voided waybill refuses the whole request and records nothing', async () => {
  for (const [reason, code] of [
    ['CARRIER_SWITCHED', 'CARRIER_SWITCHED'],
    ['SHIPMENT_CANCELLED', 'CANCELLED'],
  ]) {
    const f = fixture({ switched: reason });
    // S1 is printed once first, so the refused request is a reprint of S1 plus the voided S2.
    await f.print({ shipment_ids: [S1] });
    const out = await failure(f.print({ shipment_ids: [S1, S2] }));
    assert.deepEqual(
      [out.status, out.code, out.fields],
      [409, 'LABEL_NOT_AVAILABLE', [`shipment_ids[1].status:${code}`]]
    );
    assert.deepEqual(
      f.prints.map((p) => p.shipment_id),
      [S1]
    );
    assert.equal(f.audits.length, 1);
    const alone = await failure(f.print({ shipment_ids: [S2] }));
    assert.deepEqual(alone.fields, [`shipment_ids[0].status:${code}`]);
  }
});
