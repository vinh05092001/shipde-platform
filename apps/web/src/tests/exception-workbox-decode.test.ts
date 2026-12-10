import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  API_BASE,
  decodeWorkbox,
  findWorkboxCase,
  type WorkboxFilters,
} from '@/features/exceptions/exceptions-api';

// FEAT-EXC-02 Slice B (D11), review round 4: the decoder accepts exactly what OpenAPI's
// ExceptionWorkboxResponse allows and rejects only what it forbids.
const NONE: WorkboxFilters = { type: '', status: '' };

const item = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  shipment_id: '22222222-2222-4222-8222-222222222222',
  tracking_code: 'GHN123',
  carrier_code: 'GHN',
  shipment_status: 'IN_TRANSIT',
  exception_type: 'DELIVERY_FAIL',
  status: 'OPEN',
  cod_amount: 100000,
  assigned_to: null,
  warehouse_id: 'HN-01',
  branch_id: null,
  priority_score: 10,
  deadline_at: '2026-12-03T10:00:00Z',
  due_state: 'DUE_SOON',
  failed_attempts: 2,
  created_at: '2026-12-01T08:00:00.123+07:00',
  ...over,
});

const body = (items: unknown[], meta: Record<string, unknown> = {}, extra = {}) => ({
  data: items,
  meta: {
    correlation_id: 'corr-1',
    page: 1,
    page_size: 50,
    evaluated_at: '2026-12-03T09:00:00Z',
    ...meta,
  },
  ...extra,
});

const accepts = (b: unknown) => assert.notEqual(decodeWorkbox(b, 1, NONE), null);
const rejects = (b: unknown) => assert.equal(decodeWorkbox(b, 1, NONE), null);

test('the gate reads a finished case once by id with the current token and cancellation signal', async (t) => {
  const row = item({ id: 'abcdef12-1111-4111-8111-111111111111', status: 'RETURNED' });
  const meta = { correlation_id: 'case-read', evaluated_at: row.created_at, version: 7 };
  const controller = new AbortController();
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(url);
    assert.equal(init.signal, controller.signal);
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer current-token');
    return Response.json({ data: row, meta });
  });
  const id = row.id.toUpperCase();
  const read = await findWorkboxCase('current-token', id, controller.signal, () => {});
  assert.deepEqual(urls, [`${API_BASE}/api/v1/exceptions/${id}`]);
  assert.deepEqual(read, { ...row, version: 7 });
});

test('the gate rejects off-contract detail rows and metadata', async (t) => {
  const row = item();
  const meta = { correlation_id: 'case-read', evaluated_at: row.created_at, version: 1 };
  for (const response of [
    { data: [row], meta },
    { data: { ...row, extra: true }, meta },
    { data: { ...row, id: row.shipment_id }, meta },
    { data: row, meta: { ...meta, version: undefined } },
    { data: row, meta: { ...meta, version: 0 } },
    { data: row, meta: { ...meta, version: 2147483648 } },
    { data: row, meta: { ...meta, version: 1.5 } },
    { data: row, meta: { ...meta, evaluated_at: 'invalid' } },
    { data: row, meta: { ...meta, correlation_id: null } },
  ]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(response));
    await assert.rejects(
      findWorkboxCase('token', row.id, new AbortController().signal, () => {}),
      {
        name: 'WorkboxError',
        kind: 'unavailable',
      }
    );
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test('workbox versions follow case ids and legacy rows remain readable', () => {
  const first = item();
  const second = item({ id: '33333333-3333-4333-8333-333333333333', assigned_to: first.id });
  const page = decodeWorkbox(
    body([first, second], { case_versions: { [second.id]: 2147483647, [first.id]: 1 } }),
    1,
    NONE
  );
  assert.deepEqual(page?.items, [
    { ...first, version: 1 },
    { ...second, version: 2147483647 },
  ]);
  assert.deepEqual(decodeWorkbox(body([first]), 1, NONE)?.items, [first]);
  accepts(body([], { case_versions: {} }));
});

test('a version map must cover exactly the returned cases with valid assignment versions', () => {
  const row = item();
  for (const version of [null, '2', 0, -1, 1.5, 2147483648]) {
    rejects(body([row], { case_versions: { [row.id]: version } }));
  }
  for (const map of [
    null,
    [],
    {},
    { [row.shipment_id]: 2 },
    { [row.id]: 2, [row.shipment_id]: 3 },
  ]) {
    rejects(body([row], { case_versions: map }));
  }
  rejects(body([row, row], { case_versions: { [row.id]: 2, [row.shipment_id]: 3 } }));
});

test('plain string fields accept the empty string (no minLength in OpenAPI)', () => {
  accepts(body([item({ warehouse_id: '' })]));
  accepts(body([item({ branch_id: '' })]));
  accepts(body([item({ tracking_code: '' })]));
  accepts(body([item({ warehouse_id: ' any ref/with spaces ', branch_id: 'BR 1' })]));
  accepts(body([item({ warehouse_id: null, branch_id: null })]));
});

test('the open envelope and meta accept extra keys; correlation_id is any string', () => {
  accepts(body([item()], { extra: true }, { links: {} }));
  accepts(body([item()], { correlation_id: 'with space/and:symbols' }));
  accepts(body([item()], { correlation_id: '' }));
  rejects(body([item()], { correlation_id: null }));
});

test('priority_score is any integer; cod_amount any safe integer from 0', () => {
  accepts(body([item({ priority_score: -5 })]));
  accepts(body([item({ priority_score: 2 ** 60 })]));
  accepts(body([item({ cod_amount: 0 })]));
  accepts(body([item({ cod_amount: Number.MAX_SAFE_INTEGER })]));
  rejects(body([item({ priority_score: 1.5 })]));
  rejects(body([item({ cod_amount: -1 })]));
  rejects(body([item({ cod_amount: 2 ** 60 })]));
});

test('what the contract forbids is still rejected', () => {
  rejects(body([item({ warehouse_id: 7 })]));
  rejects(body([item({ branch_id: undefined })]));
  rejects(body([item({ tracking_code: null })]));
  rejects(body([item({ unexpected: 1 })])); // ExceptionWorkItem is closed
  rejects(body([item({ assigned_to: 'not-a-uuid' })]));
  rejects(body([item({ carrier_code: 'DHL' })]));
  rejects(body([item({ deadline_at: '2026-02-30T10:00:00Z' })]));
  rejects(body([item({ due_state: 'LATE' })]));
  const { meta: _meta, ...noMeta } = body([item()]);
  rejects(noMeta);
});

test('AC-EXC-02-11 failed_attempts is a required integer from 0 (Slice A2, D15)', () => {
  accepts(body([item({ failed_attempts: 0 })]));
  accepts(body([item({ failed_attempts: 7 })]));
  rejects(body([item({ failed_attempts: -1 })]));
  rejects(body([item({ failed_attempts: 1.5 })]));
  rejects(body([item({ failed_attempts: '2' })]));
  rejects(body([item({ failed_attempts: null })]));
  const { failed_attempts: _omitted, ...missing } = item();
  rejects(body([missing]));
});
