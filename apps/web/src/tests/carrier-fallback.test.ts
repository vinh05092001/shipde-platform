import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { checklistSteps, decodeFallback, stateLabel } from '@/features/carriers/fallback';

// FEAT-CAR-09 Slice B (AC-CAR-09-08): the strict plan decoder and the Vietnamese checklist.
const ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const item = (extra: object = {}) => ({
  capability: 'CREATE_SHIPMENT',
  evidence: 'VERIFIED_OFFICIAL',
  state: 'UNAVAILABLE',
  channel: 'MANUAL',
  reason: 'TEMPORARILY_UNAVAILABLE',
  ...extra,
});
const plan = (extra: object = {}) => ({
  account_id: ID,
  carrier_code: 'GHN',
  account_status: 'ACTIVE',
  evidence_date: '2026-08-24',
  capabilities: [
    item(),
    item({ capability: 'TRACKING_POLLING', state: 'API_READY', channel: 'API', reason: null }),
  ],
  ...extra,
});
const ok = (data: unknown, meta: object = { correlation_id: 'corr-1' }) =>
  decodeFallback(new Response(null, { status: 200 }), { success: true, data, meta }, ID);

test('a well-formed plan decodes; an off-contract one is an error', () => {
  const good = ok(plan());
  assert.equal(good.ok, true);
  const bad = [
    plan({ extra: 1 }),
    plan({ account_id: '00000000-0000-4000-8000-000000000001' }),
    plan({ evidence_date: '2026-02-30' }),
    plan({ capabilities: [] }),
    plan({ capabilities: [item(), item()] }),
    plan({ capabilities: [item({ channel: 'API' })] }),
    plan({ capabilities: [item({ state: 'API_READY', channel: 'API' })] }),
    plan({ capabilities: [item({ state: 'UNSUPPORTED' })] }),
    plan({ capabilities: [item({ reason: null })] }),
    plan({ capabilities: [item({ capability: 'SETTLEMENT' })] }),
    plan({ capabilities: [item({ capability: 'TELEPORT' })] }),
  ];
  for (const data of bad) assert.equal(ok(data).ok, false, JSON.stringify(data));
  assert.equal(ok(plan(), {}).ok, false);
  assert.equal(ok(plan(), { correlation_id: 'corr-1', page: 1 }).ok, false);
});

test('error statuses map to kinds with a safe correlation id only', () => {
  const fail = (status: number, correlation: string) =>
    decodeFallback(
      new Response(null, { status }),
      { error: { code: 'X', message: 'secret' }, meta: { correlation_id: correlation } },
      ID
    );
  assert.deepEqual(fail(401, 'c-1'), { ok: false, kind: 'expired', correlationId: 'c-1' });
  assert.deepEqual(fail(403, 'c-2'), { ok: false, kind: 'forbidden', correlationId: 'c-2' });
  assert.deepEqual(fail(404, 'c-3'), { ok: false, kind: 'not_found', correlationId: 'c-3' });
  assert.deepEqual(fail(503, 'c-4'), { ok: false, kind: 'unavailable', correlationId: 'c-4' });
  assert.deepEqual(fail(500, '0912 345 678'), { ok: false, kind: 'error', correlationId: null });
});

test('unsupported and unavailable read differently; the checklist never offers an API resend', () => {
  assert.equal(stateLabel(item({ state: 'UNSUPPORTED' }) as never).text, 'Chưa hỗ trợ');
  assert.equal(stateLabel(item() as never).text, 'Tạm thời không dùng được');
  const outage = checklistSteps(item() as never, 'GHN');
  assert.match(outage[0], /^Kiểm tra trên cổng Giao Hàng Nhanh/);
  assert.ok(outage.some((s) => s.includes('không gửi lại yêu cầu qua API')));
  const file = checklistSteps(
    item({ capability: 'SETTLEMENT', channel: 'FILE', reason: 'UNVERIFIED' }) as never,
    'JT'
  );
  assert.match(file[0], /file đối soát.*J&T Express/);
  assert.ok(!file.some((s) => /API/.test(s)));
});

test('no step sends the operator to a Ship Dễ screen that cannot take the work', () => {
  // SCR-IMPORT-01 (Nhập dữ liệu) accepts only the branches template, and no screen records a
  // waybill made on a carrier portal, so the steps hand the file or code to a person instead.
  const all = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'].flatMap((carrier) =>
    [
      item(),
      item({ reason: 'ACCOUNT_NOT_VERIFIED' }),
      item({ capability: 'SETTLEMENT', channel: 'FILE', reason: 'UNVERIFIED' }),
      item({ capability: 'SETTLEMENT', channel: 'FILE', reason: 'TEMPORARILY_UNAVAILABLE' }),
    ].flatMap((i) => checklistSteps(i as never, carrier))
  );
  assert.ok(!all.some((s) => /Nhập dữ liệu|mục .* của Ship Dễ|vào đơn trên Ship Dễ/.test(s)));
  const file = checklistSteps(
    item({ capability: 'SETTLEMENT', channel: 'FILE', reason: 'UNVERIFIED' }) as never,
    'GHN'
  );
  assert.ok(file.some((s) => s.includes('không sửa nội dung')));
  assert.ok(file.some((s) => s.includes('người phụ trách đối soát')));
  const portal = checklistSteps(item() as never, 'GHN');
  assert.ok(portal.some((s) => s.includes('người phụ trách đơn')));
});
