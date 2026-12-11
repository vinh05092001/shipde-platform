import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodePrintFailure,
  decodePrintResponse,
  PrintError,
  type PrintRead,
  parseShipmentIds,
  printLabels,
} from '@/features/labels/label-print-api';
import { pageCss } from '@/features/labels/LabelPrintParts';
import { settlePrint } from '@/features/labels/useLabelPrint';

// FEAT-LBL-02 Slice B (D7): AC-LBL-02-06 single print, AC-LBL-02-07 bulk, AC-LBL-02-08 refusals.
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const label = (id: string, code: string) => ({
  shipment_id: id,
  order_id: '00000000-0000-4000-8000-000000000002',
  order_code: 'DH-1001',
  carrier_code: 'GHN',
  tracking_code: code,
  status: 'PICKING',
  source: 'SHIPDE_NORMALIZED',
  barcode: { symbology: 'CODE128', value: code },
  sender: {
    name: 'Kho Quận 7',
    contact_name: 'Chị Lan',
    phone: '0281234567',
    address_line: '12 Nguyễn Thị Thập',
    ward: null,
    district: 'Quận 7',
    province: 'TP. Hồ Chí Minh',
  },
  recipient: {
    name: 'Anh Minh',
    phone: '091****678',
    phone_masked: true,
    address_line: '5 Lê Lợi',
    ward: 'Phường Bến Nghé',
    district: null,
    province: 'TP. Hồ Chí Minh',
  },
  cod_amount: 1250000,
  declared_weight_g: 1250,
  shipment_created_at: '2026-12-03T01:00:00Z',
});
const item = (id: string, extra: object = {}) => ({
  shipment_id: id,
  print_number: 1,
  reprint: false,
  paper_size: 'A5',
  paper_size_source: 'WAREHOUSE',
  dpi: 300,
  printer_name: 'Zebra kho 7',
  label: label(id, id === A ? 'GHNA1' : 'GHNB2'),
  ...extra,
});
const ok = (items: object[], meta: object = {}) => ({
  data: { items },
  meta: { correlation_id: 'corr-print', printed_at: '2026-12-04T03:00:00Z', ...meta },
});
const refusal = (code: string, field?: string, fieldCode = 'X') => ({
  error: {
    code,
    message: 'server text',
    retryable: code === 'PRINT_IN_PROGRESS',
    ...(field && { fields: [{ field, code: fieldCode, message: 'x' }] }),
  },
  meta: { correlation_id: `corr-${code}` },
});

test('AC-LBL-02-07: the ids query is trimmed, de-duplicated in order, 1 to 50 UUIDs or nothing', () => {
  assert.deepEqual(parseShipmentIds(` ${A}, ${B.toUpperCase()},${B},,${A.toUpperCase()} `), [
    A,
    B.toUpperCase(),
  ]);
  for (const raw of ['', ' , ', null, undefined, `${A},nope`, `${A};${B}`]) {
    assert.equal(parseShipmentIds(raw), null, String(raw));
  }
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const fifty = Array.from({ length: 50 }, (_, n) => id(n));
  assert.equal(parseShipmentIds(fifty.join(','))?.length, 50);
  assert.equal(parseShipmentIds([...fifty, id(50)].join(',')), null);
});

test('AC-LBL-02-06/07: a recorded answer decodes only item by item in the order sent', () => {
  const read = decodePrintResponse(ok([item(A), item(B, { print_number: 2, reprint: true })]), [
    A,
    B,
  ]);
  assert.deepEqual(
    read?.items.map((i) => [i.shipment_id, i.print_number, i.reprint]),
    [
      [A, 1, false],
      [B, 2, true],
    ]
  );
  assert.equal(read?.correlationId, 'corr-print');
  for (const [name, body] of [
    ['wrong order', ok([item(B), item(A)])],
    ['missing item', ok([item(A)])],
    ['extra key', ok([item(A, { raw: 1 }), item(B)])],
    ['reprint on number 1', ok([item(A, { reprint: true }), item(B)])],
    ['number 2 not a reprint', ok([item(A, { print_number: 2 }), item(B)])],
    ['number 0', ok([item(A, { print_number: 0 }), item(B)])],
    ['bad paper', ok([item(A, { paper_size: 'A3' }), item(B)])],
    ['bad source', ok([item(A, { paper_size_source: 'USER' }), item(B)])],
    ['bad dpi', ok([item(A, { dpi: 600 }), item(B)])],
    ['label of another shipment', ok([item(A, { label: label(B, 'GHNB2') }), item(B)])],
    ['bad printed_at', ok([item(A), item(B)], { printed_at: 'today' })],
    ['empty correlation id', ok([item(A), item(B)], { correlation_id: '' })],
  ] as const) {
    assert.equal(decodePrintResponse(body, [A, B]), null, name);
  }
  assert.ok(decodePrintResponse(ok([item(A, { printer_name: null })]), [A]));
});

test('AC-LBL-02-08: refusals decided on the status and the envelope code, never server text', () => {
  const ids = [A, B];
  const at = (status: number, body: unknown) => {
    const e = decodePrintFailure(status, body, ids, 'corr-h');
    return [e.kind, e.correlationId, e.detail.index, e.detail.reason, e.detail.code];
  };
  assert.deepEqual(at(404, refusal('RESOURCE_NOT_FOUND', 'shipment_ids[1]', 'NOT_FOUND')), [
    'not_found',
    'corr-RESOURCE_NOT_FOUND',
    1,
    undefined,
    undefined,
  ]);
  assert.deepEqual(at(409, refusal('LABEL_NOT_AVAILABLE', 'shipment_ids[0].status', 'CANCELLED')), [
    'no_label',
    'corr-LABEL_NOT_AVAILABLE',
    0,
    'CANCELLED',
    undefined,
  ]);
  assert.equal(
    decodePrintFailure(
      409,
      refusal('LABEL_NOT_AVAILABLE', 'shipment_ids[1].warehouse_id', 'MISSING_SENDER'),
      ids,
      null
    ).detail.reason,
    'MISSING_SENDER'
  );
  // A reason this screen does not know (e.g. one a later slice adds) is the generic no-label text.
  assert.equal(
    decodePrintFailure(
      409,
      refusal('LABEL_NOT_AVAILABLE', 'shipment_ids[1].status', 'VOIDED'),
      ids,
      null
    ).detail.reason,
    'UNKNOWN'
  );
  // A position outside the list sent names no shipment.
  assert.equal(
    decodePrintFailure(404, refusal('RESOURCE_NOT_FOUND', 'shipment_ids[2]'), ids, null).detail
      .index,
    undefined
  );
  assert.deepEqual(at(409, refusal('PRINT_IN_PROGRESS')).slice(0, 2), [
    'in_progress',
    'corr-PRINT_IN_PROGRESS',
  ]);
  assert.deepEqual(at(409, refusal('SHIPMENT_LOCKED')), [
    'conflict',
    'corr-SHIPMENT_LOCKED',
    undefined,
    undefined,
    'SHIPMENT_LOCKED',
  ]);
  assert.equal(decodePrintFailure(409, refusal('<b>x</b>'), ids, null).detail.code, undefined);
  assert.deepEqual(at(409, null).slice(0, 2), ['conflict', 'corr-h']);
  assert.equal(at(400, refusal('VALIDATION_ERROR'))[0], 'invalid');
  assert.equal(at(413, null)[0], 'invalid');
  for (const status of [500, 503, 418]) assert.equal(at(status, null)[0], 'unavailable');
});

type Sent = { url: string; init: RequestInit };
type Stub = { status: number; header?: string; json?: () => Promise<unknown> };
async function answerFor(
  stub: Stub,
  ids: string[] = [A],
  paper: 'A6' | null = null
): Promise<[PrintRead | PrintError, Sent | null]> {
  let sent: Sent | null = null;
  Object.assign(globalThis, {
    fetch: async (url: string, init: RequestInit) => {
      sent = { url, init };
      if (stub.status === 0) throw new TypeError('fetch failed');
      return {
        status: stub.status,
        headers: new Headers(stub.header ? { 'x-correlation-id': stub.header } : {}),
        json: stub.json ?? (() => assert.fail('body must not be read')),
      };
    },
  });
  const result = await printLabels('token-a', ids, paper, new AbortController().signal).catch(
    (e: PrintError) => e
  );
  return [result, sent];
}

test('AC-LBL-02-06/07: one POST per print with the ids in order and the chosen paper only', async () => {
  const [read, sent] = await answerFor({ status: 200, json: async () => ok([item(A), item(B)]) }, [
    A,
    B,
  ]);
  assert.ok(!(read instanceof PrintError) && read.items.length === 2);
  assert.ok(sent);
  const { url, init } = sent as Sent;
  assert.match(url, /\/api\/v1\/shipments\/labels\/print$/);
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), { shipment_ids: [A, B] });
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer token-a');
  const [, withPaper] = await answerFor(
    { status: 200, json: async () => ok([item(A)]) },
    [A],
    'A6'
  );
  assert.deepEqual(JSON.parse(String((withPaper as Sent).init.body)), {
    shipment_ids: [A],
    paper_size: 'A6',
  });
});

test('AC-LBL-02-08: 401/403 on the status line, network and off-contract answers unavailable', async () => {
  for (const [status, kind] of [
    [401, 'session'],
    [403, 'forbidden'],
  ] as const) {
    const [error] = await answerFor({ status, header: `corr-${status}` });
    assert.ok(error instanceof PrintError);
    assert.deepEqual([error.kind, error.correlationId], [kind, `corr-${status}`]);
  }
  const [network] = await answerFor({ status: 0 });
  assert.ok(network instanceof PrintError && network.kind === 'unavailable');
  const [off] = await answerFor({ status: 200, header: 'corr-h', json: async () => ok([item(B)]) });
  assert.ok(off instanceof PrintError);
  assert.deepEqual([off.kind, off.correlationId], ['unavailable', 'corr-h']);
  const [busy] = await answerFor({ status: 409, json: async () => refusal('PRINT_IN_PROGRESS') });
  assert.ok(busy instanceof PrintError && busy.kind === 'in_progress');
  const [unreadable] = await answerFor({
    status: 404,
    header: 'corr-h',
    json: () => Promise.reject(new SyntaxError('x')),
  });
  assert.ok(unreadable instanceof PrintError);
  assert.deepEqual([unreadable.kind, unreadable.correlationId], ['not_found', 'corr-h']);
});

const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: globalThis,
  localStorage: { getItem: (key: string) => storage.get(key) ?? null },
});

test('AC-LBL-02-08: a print answered after the session changed shows nothing from it', () => {
  const session = { token: 'token-a', generation: 1 };
  const read = decodePrintResponse(ok([item(A)]), [A]);
  assert.ok(read);
  const never = () => assert.fail('a stale 401 must not reach the session handler');
  storage.set('shipde_session_ref', 'token-b');
  for (const answer of [{ read }, { caught: new PrintError('session', 'c') }]) {
    const settled = settlePrint(answer, session, never);
    assert.deepEqual([settled.read, settled.error?.kind], [null, 'session_changed']);
  }
  storage.set('shipde_session_ref', 'token-a');
  assert.equal(settlePrint({ read }, session, never).read, read);
  assert.equal(
    settlePrint({ caught: new PrintError('session') }, session, () => false).error?.kind,
    'session_changed'
  );
  assert.equal(settlePrint({ caught: new Error('x') }, session, never).error?.kind, 'unavailable');
});

test('AC-LBL-02-06/07: the printed page follows the recorded paper size', () => {
  assert.match(pageCss('A5'), /@page \{ size: 148mm 210mm; margin: 0; \}/);
  assert.match(pageCss('K80'), /size: 80mm 150mm/);
  const batch = pageCss(null);
  for (const rule of ['paper-A6 { size: 105mm 148mm', 'paper-A4 { size: 210mm 297mm']) {
    assert.ok(batch.includes(rule), rule);
  }
});
