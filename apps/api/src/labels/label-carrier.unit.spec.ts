import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchCarrierLabel } from './label-carrier';
import {
  MAX_LABEL_BYTES,
  normalizeCarrierLabel,
  type CarrierLabelGateway,
  type CarrierLabelRequest,
} from './label-carrier-gateway';
import { ACCOUNT, failure, fixture, SHIPMENT, SHOP, WH_B, type Opts } from './label.unit-support';

const WAYBILL = 'GHN123ABC';
const PRINT = 'shipment:print_handover';
const b64 = (text: string) => Buffer.from(text, 'latin1').toString('base64');
const PDF = b64('%PDF-1.7 label');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('base64');
const ok = (extra: Record<string, unknown> = {}) => ({
  kind: 'SUCCEEDED',
  format: 'PDF',
  content_base64: PDF,
  tracking_code: WAYBILL,
  ...extra,
});

/** A label adapter wired for GHN; every call is recorded, with the trail of reads before it. */
function wired(answer: () => Promise<unknown>) {
  const calls: Array<{ request: CarrierLabelRequest; signal: AbortSignal; before: string[] }> = [];
  let trail: string[] = [];
  const gateway: CarrierLabelGateway = {
    supportsLabel: (carrier) => carrier === 'GHN',
    getLabel: (request, signal) => {
      calls.push({ request, signal, before: [...trail] });
      return answer();
    },
  };
  const make = (opts: Opts = {}) => {
    const f = fixture({ gateway, allowed: true, permissions: [PRINT, 'pii:unmask'], ...opts });
    trail = f.reads;
    return f;
  };
  return { calls, make };
}

/** Runs `run` with console.warn captured; returns what was logged. */
async function quiet<T>(run: () => Promise<T>): Promise<{ value: T; logs: string[] }> {
  const logs: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => void logs.push(String(line));
  try {
    return { value: await run(), logs };
  } finally {
    console.warn = original;
  }
}

test('AC-LBL-01-09 a wired, allowed adapter label is returned as CARRIER beside the normalized data', async () => {
  const w = wired(async () => ok());
  const f = w.make();
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'CARRIER');
  assert.deepEqual(view.carrier_document, { format: 'PDF', content_base64: PDF, byte_length: 14 });
  assert.equal(view.tracking_code, WAYBILL);
  assert.deepEqual(view.barcode, { symbology: 'CODE128', value: WAYBILL });
  assert.equal(view.recipient.phone, '0912345678');
  assert.equal(w.calls.length, 1);
  assert.deepEqual(w.calls[0].request, {
    merchant_id: SHOP,
    carrier_account_id: ACCOUNT,
    carrier_code: 'GHN',
    environment: 'production',
    tracking_code: WAYBILL,
  });
  assert.ok(Object.isFrozen(w.calls[0].request));
  assert.deepEqual(f.checks, [{ merchant_id: SHOP, account_id: ACCOUNT, capability: 'LABEL' }]);
  // The carrier is asked only after the snapshot read its clock (the last read of the snapshot).
  assert.equal(w.calls[0].before.at(-1), 'snapshot-end');
});

test('AC-LBL-01-10 a printer without pii:unmask gets the masked normalized label; no carrier call', async () => {
  const w = wired(async () => ok());
  const f = w.make({ permissions: [PRINT] });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'SHIPDE_NORMALIZED');
  assert.equal(Object.hasOwn(view, 'carrier_document'), false);
  assert.equal(view.recipient.phone, '091****678');
  assert.equal(w.calls.length, 0);
  assert.deepEqual(f.checks, []);
  assert.equal(f.reads.includes('account'), false);
});

test('AC-LBL-01-10 the default binding never asks the carrier and serves the A1 label unchanged', async () => {
  const f = fixture();
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'SHIPDE_NORMALIZED');
  assert.equal(Object.hasOwn(view, 'carrier_document'), false);
  assert.equal(f.reads.includes('account'), false);
  assert.deepEqual(f.checks, []);
});

test('AC-LBL-01-10 no environment or a refused LABEL capability makes no carrier call', async () => {
  for (const opts of [{ environment: null }, { allowed: false }] as Opts[]) {
    const w = wired(async () => ok());
    const f = w.make(opts);
    const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
    assert.equal(view.source, 'SHIPDE_NORMALIZED');
    assert.equal(Object.hasOwn(view, 'carrier_document'), false);
    assert.equal(w.calls.length, 0);
  }
  const noEnv = wired(async () => ok()).make({ environment: null });
  await noEnv.service.read(noEnv.actor, SHIPMENT, 'c1');
  assert.deepEqual(noEnv.checks, []);
});

test('AC-LBL-01-10 an adapter throw, rejection or unusable answer falls back with a data-free log', async () => {
  const answers: Array<() => Promise<unknown>> = [
    () => {
      throw new Error(`boom ${WAYBILL}`);
    },
    () => Promise.reject(new Error('down')),
    async () => ok({ tracking_code: 'OTHER1' }),
    async () => ({ kind: 'REJECTED' }),
  ];
  for (const answer of answers) {
    const w = wired(answer);
    const f = w.make();
    const { value, logs } = await quiet(() => f.service.read(f.actor, SHIPMENT, 'c1'));
    assert.equal(value.view.source, 'SHIPDE_NORMALIZED');
    assert.equal(Object.hasOwn(value.view, 'carrier_document'), false);
    assert.equal(w.calls.length, 1);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /UNUSABLE_ANSWER/);
    assert.doesNotMatch(logs[0], new RegExp(`${WAYBILL}|${SHIPMENT}|${SHOP}`));
  }
});

test('AC-LBL-01-10 at the deadline the call is aborted and the normalized label is served', async () => {
  let signal: AbortSignal | undefined;
  const gateway: CarrierLabelGateway = {
    supportsLabel: () => true,
    getLabel: (_request, s) => {
      signal = s;
      return new Promise(() => undefined);
    },
  };
  const request = Object.freeze({
    merchant_id: SHOP,
    carrier_account_id: ACCOUNT,
    carrier_code: 'GHN',
    environment: 'production',
    tracking_code: WAYBILL,
  });
  const { value, logs } = await quiet(() => fetchCarrierLabel(gateway, request, 20));
  assert.equal(value, null);
  assert.equal(signal?.aborted, true);
  assert.match(logs[0], /DEADLINE/);
});

test('AC-LBL-01-10 only a well-formed label of the same waybill is accepted', () => {
  const zpl = normalizeCarrierLabel(
    ok({ format: 'ZPL', content_base64: b64('^XA^FDx^XZ') }),
    WAYBILL
  );
  assert.equal(zpl?.format, 'ZPL');
  const png = normalizeCarrierLabel(ok({ format: 'PNG', content_base64: PNG }), WAYBILL);
  assert.equal(png?.byte_length, 9);
  assert.ok(Object.isFrozen(png));
  const oversize = Buffer.alloc(MAX_LABEL_BYTES + 1, 0x20);
  oversize.write('%PDF-');
  for (const bad of [
    null,
    'SUCCEEDED',
    ok({ kind: 'NOT_SENT' }),
    ok({ tracking_code: 'ghn123abc' }),
    ok({ tracking_code: undefined }),
    ok({ format: 'GIF' }),
    ok({ format: 'pdf' }),
    ok({ content_base64: '' }),
    ok({ content_base64: 'JVBERi0' }),
    ok({ content_base64: `${PDF}\n` }),
    ok({ content_base64: 'JVBE*i0x' }),
    ok({ content_base64: 42 }),
    ok({ content_base64: b64('<html>') }),
    ok({ format: 'PNG' }),
    ok({ content_base64: oversize.toString('base64') }),
  ]) {
    assert.equal(normalizeCarrierLabel(bad, WAYBILL), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

test('AC-LBL-01-11 refused, cancelled, unissued and out-of-scope reads never reach the carrier', async () => {
  const cases: Array<[Opts, number]> = [
    [{ status: 'DRAFT', trackingCode: '' }, 409],
    [{ status: 'CANCELLED' }, 409],
    [{ status: 'PICKING', event: 'CANCELLED' }, 409],
    [{ wh: WH_B }, 404],
    [{ permissions: ['shipment:track_exceptions'] }, 403],
  ];
  for (const [opts, status] of cases) {
    const w = wired(async () => ok());
    const f = w.make(opts);
    assert.equal((await failure(f.service.read(f.actor, SHIPMENT, 'c1'))).status, status);
    assert.equal(w.calls.length, 0);
    assert.deepEqual(f.checks, []);
  }
});
