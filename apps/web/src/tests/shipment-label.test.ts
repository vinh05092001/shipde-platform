import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CODE128_PATTERNS,
  code128Bars,
  code128Values,
  QUIET_ZONE,
} from '@/features/labels/code128';
import {
  decodeNoLabel,
  decodeResponse,
  fetchLabel,
  LabelError,
  type LabelRead,
} from '@/features/labels/label-api';
import { codText, groupDigits } from '@/features/labels/LabelSheet';
import { settleLabel } from '@/features/labels/useShipmentLabel';

// FEAT-LBL-01 Slice B (D9): AC-LBL-01-06 rendering, AC-LBL-01-07 no label, AC-LBL-01-08 failures.
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const label = (extra: object = {}) => ({
  shipment_id: SHIPMENT,
  order_id: '00000000-0000-4000-8000-000000000002',
  order_code: 'DH-1001',
  carrier_code: 'GHN',
  tracking_code: 'GHNLM8X2K9',
  status: 'PICKING',
  source: 'SHIPDE_NORMALIZED',
  barcode: { symbology: 'CODE128', value: 'GHNLM8X2K9' },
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
  ...extra,
});
const body = (data: object = label(), meta: object = {}) => ({
  data,
  meta: { correlation_id: 'corr-1', generated_at: '2026-12-03T03:00:00Z', ...meta },
});

test('AC-LBL-01-06: Code 128 B symbols, check digit and bar layout', () => {
  assert.equal(CODE128_PATTERNS.length, 107);
  assert.equal(new Set(CODE128_PATTERNS).size, 107);
  const modules = (p: string) => [...p].reduce((sum, d) => sum + Number(d), 0);
  CODE128_PATTERNS.forEach((p, i) => assert.equal(modules(p), i === 106 ? 13 : 11, String(i)));
  // ISO/IEC 15417 parity: bar modules are even and space modules odd in every symbol.
  for (const p of CODE128_PATTERNS) {
    const bars = [...p].filter((_, i) => i % 2 === 0).reduce((sum, d) => sum + Number(d), 0);
    assert.equal(bars % 2, 0, p);
    assert.equal((modules(p) - bars) % 2, 1, p);
  }
  // PJJ123C: 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879; 879 mod 103 = 55.
  assert.deepEqual(code128Values('PJJ123C'), [104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
  const symbol = code128Bars('PJJ123C');
  assert.ok(symbol);
  // Nine 11-module symbols, the 13-module stop and both quiet zones.
  assert.equal(symbol.width, 9 * 11 + 13 + 2 * QUIET_ZONE);
  // Three bars per symbol, four in the stop symbol; the first bar starts after the quiet zone.
  assert.equal(symbol.bars.length, 9 * 3 + 4);
  assert.deepEqual(symbol.bars[0], { x: QUIET_ZONE, width: 2 });
  for (const text of ['', '   ', 'MÃ01', 'A\u0007']) assert.equal(code128Values(text), null, text);
});

test('AC-LBL-01-06: integer VND and grams with dot grouping; zero COD reads as none', () => {
  assert.equal(codText(1250000), '1.250.000 ₫');
  assert.equal(codText(0), 'Không thu hộ');
  assert.equal(groupDigits(999), '999');
  assert.equal(groupDigits(Number.MAX_SAFE_INTEGER), '9.007.199.254.740.991');
});

test('AC-LBL-01-06: a published label decodes for the requested shipment, any UUID case', () => {
  const read = decodeResponse(body(), SHIPMENT);
  assert.equal(read?.correlationId, 'corr-1');
  assert.equal(read?.generatedAt, '2026-12-03T03:00:00Z');
  assert.equal(read?.label.recipient.phone_masked, true);
  const upper = '8F3E2A1B-C4D5-4E6F-A7B8-C9D0E1F2A3B4';
  assert.ok(decodeResponse(body(label({ shipment_id: upper.toLowerCase() })), upper));
  assert.ok(decodeResponse(body(label({ cod_amount: 0 })), SHIPMENT));
  assert.equal(decodeResponse(body(label({ status: 'DRAFT' })), SHIPMENT)?.label.status, 'DRAFT');
});

test('AC-LBL-01-08: off-contract answers are refused whole', () => {
  const refused: [string, unknown][] = [
    ['extra data key', body(label({ raw: 1 }))],
    ['missing data key', body((({ order_code: _, ...rest }) => rest)(label()))],
    ['extra sender key', body(label({ sender: { ...label().sender, tax_id: 'x' } }))],
    [
      'recipient null province',
      body(label({ recipient: { ...label().recipient, province: null } })),
    ],
    ['sender null district', body(label({ sender: { ...label().sender, district: null } }))],
    [
      'phone_masked not boolean',
      body(label({ recipient: { ...label().recipient, phone_masked: 'yes' } })),
    ],
    ['another shipment', body(label({ shipment_id: '00000000-0000-4000-8000-000000000009' }))],
    ['unknown carrier', body(label({ carrier_code: 'VTP' }))],
    ['unknown status', body(label({ status: 'FAILED' }))],
    ['carrier source', body(label({ source: 'CARRIER' }))],
    ['other symbology', body(label({ barcode: { symbology: 'QR', value: 'GHNLM8X2K9' } }))],
    [
      'barcode not the tracking code',
      body(label({ barcode: { symbology: 'CODE128', value: 'GHN000' } })),
    ],
    [
      'tracking code outside set B',
      body(label({ tracking_code: 'MÃ1', barcode: { symbology: 'CODE128', value: 'MÃ1' } })),
    ],
    ['negative COD', body(label({ cod_amount: -1 }))],
    ['fractional COD', body(label({ cod_amount: 10.5 }))],
    ['unsafe COD', body(label({ cod_amount: 2 ** 53 }))],
    ['COD as text', body(label({ cod_amount: '1250000' }))],
    ['fractional weight', body(label({ declared_weight_g: 1.5 }))],
    ['bad created time', body(label({ shipment_created_at: '2026-02-30T00:00:00Z' }))],
    ['empty correlation id', body(label(), { correlation_id: '' })],
    ['bad generated time', body(label(), { generated_at: 'yesterday' })],
    ['extra meta key', body(label(), { page: 1 })],
    ['extra envelope key', { ...body(), links: {} }],
    ['no data', { meta: body().meta }],
  ];
  for (const [name, answer] of refused) assert.equal(decodeResponse(answer, SHIPMENT), null, name);
  assert.equal(decodeResponse(body(), 'not-a-uuid'), null);
});

const noLabel = (field: unknown, code: unknown, meta: object = { correlation_id: 'corr-409' }) => ({
  error: {
    code: 'LABEL_NOT_AVAILABLE',
    message: 'internal text',
    retryable: false,
    fields: [{ field, code, message: 'x' }],
  },
  meta,
});

test('AC-LBL-01-07: the 409 reason and lookup code; anything else is the generic reason', () => {
  assert.deepEqual(decodeNoLabel(noLabel('status', 'NOT_CREATED')), {
    reason: 'NOT_CREATED',
    correlationId: 'corr-409',
  });
  assert.equal(decodeNoLabel(noLabel('status', 'CANCELLED')).reason, 'CANCELLED');
  assert.equal(decodeNoLabel(noLabel('warehouse_id', 'MISSING_SENDER')).reason, 'MISSING_SENDER');
  assert.equal(decodeNoLabel(noLabel('status', 'MISSING_SENDER')).reason, 'UNKNOWN');
  assert.equal(decodeNoLabel(noLabel('status', 'toString')).reason, 'UNKNOWN');
  assert.equal(decodeNoLabel({ error: { code: 'CONFLICT', fields: [] } }).reason, 'UNKNOWN');
  assert.deepEqual(decodeNoLabel(null), { reason: 'UNKNOWN', correlationId: null });
  assert.equal(decodeNoLabel(noLabel('status', 'CANCELLED', {})).correlationId, null);
});

test('AC-LBL-03-07: a switched-away waybill has its own reason; its field must be status', () => {
  assert.deepEqual(decodeNoLabel(noLabel('status', 'CARRIER_SWITCHED')), {
    reason: 'CARRIER_SWITCHED',
    correlationId: 'corr-409',
  });
  assert.equal(decodeNoLabel(noLabel('warehouse_id', 'CARRIER_SWITCHED')).reason, 'UNKNOWN');
});

// A fetch stub: `json` throws if the body is read when the status line alone must decide.
type Stub = { status: number; header?: string; json?: () => Promise<unknown> };
async function answerFor(stub: Stub): Promise<LabelRead | LabelError> {
  Object.assign(globalThis, {
    fetch: async () => {
      if (stub.status === 0) throw new TypeError('fetch failed');
      return {
        status: stub.status,
        headers: new Headers(stub.header ? { 'x-correlation-id': stub.header } : {}),
        json: stub.json ?? (() => assert.fail('body must not be read')),
      };
    },
  });
  return fetchLabel('token-a', SHIPMENT, new AbortController().signal).catch((e: LabelError) => e);
}

test('AC-LBL-01-07/08: status-line decisions, 409 body, network and off-contract bodies', async () => {
  for (const [status, kind] of [
    [401, 'session'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [418, 'unavailable'],
  ] as const) {
    const error = await answerFor({ status, header: `corr-${status}` });
    assert.ok(error instanceof LabelError);
    assert.equal(error.kind, kind);
    assert.equal(error.correlationId, `corr-${status}`);
  }
  const cancelled = await answerFor({
    status: 409,
    header: 'corr-h',
    json: async () => noLabel('status', 'CANCELLED'),
  });
  assert.ok(cancelled instanceof LabelError);
  assert.deepEqual(
    [cancelled.kind, cancelled.reason, cancelled.correlationId],
    ['no_label', 'CANCELLED', 'corr-409']
  );
  const unreadable = await answerFor({
    status: 409,
    header: 'corr-h',
    json: () => Promise.reject(new SyntaxError('x')),
  });
  assert.ok(unreadable instanceof LabelError);
  assert.deepEqual([unreadable.reason, unreadable.correlationId], ['UNKNOWN', 'corr-h']);
  const network = await answerFor({ status: 0 });
  assert.ok(network instanceof LabelError && network.kind === 'unavailable');
  const offContract = await answerFor({
    status: 200,
    header: 'corr-h',
    json: async () => body(label({ raw: 1 })),
  });
  assert.ok(offContract instanceof LabelError);
  assert.deepEqual([offContract.kind, offContract.correlationId], ['unavailable', 'corr-h']);
  const ok = await answerFor({ status: 200, json: async () => body() });
  assert.ok(!(ok instanceof LabelError) && ok.label.tracking_code === 'GHNLM8X2K9');
});

const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: globalThis,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
});

test('AC-LBL-01-08: a stale answer of any kind shows session changed with nothing from it', () => {
  const session = { token: 'token-a', generation: 1 };
  const read = decodeResponse(body(), SHIPMENT);
  assert.ok(read);
  const never = () => assert.fail('a stale 401 must not reach the session handler');
  storage.set('shipde_session_ref', 'token-b');
  for (const answer of [
    { read },
    { caught: new LabelError('session', 'corr-401') },
    { caught: new LabelError('no_label', 'corr-409', 'CANCELLED') },
    { caught: new LabelError('forbidden', 'corr-403') },
    { caught: new TypeError('fetch failed') },
  ]) {
    const settled = settleLabel(answer, session, never);
    assert.equal(settled.read, null);
    assert.equal(settled.error?.kind, 'session_changed');
    assert.equal(settled.error?.correlationId, null);
  }
  storage.set('shipde_session_ref', 'token-a');
  // A 401 the session store refuses (an earlier sign-in) is dropped the same way.
  assert.equal(
    settleLabel({ caught: new LabelError('session', 'c') }, session, () => false).error?.kind,
    'session_changed'
  );
  let handed: string | null = null;
  const current = settleLabel({ caught: new LabelError('session', 'corr-401') }, session, (id) => {
    handed = id;
    return true;
  });
  assert.deepEqual([current.error?.kind, handed], ['session', 'corr-401']);
  const none = settleLabel(
    { caught: new LabelError('no_label', 'corr-409', 'NOT_CREATED') },
    session,
    never
  );
  assert.deepEqual([none.error?.reason, none.error?.correlationId], ['NOT_CREATED', 'corr-409']);
  assert.equal(settleLabel({ read }, session, never).read, read);
  assert.equal(
    settleLabel({ caught: new Error('boom') }, session, never).error?.kind,
    'unavailable'
  );
});
