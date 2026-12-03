import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checklist,
  checklistSteps,
  decodeFallback,
  fillFallbackLock,
  getFallback,
  lockFallback,
  readFallbackLock,
  stateLabel,
} from '@/features/carriers/fallback';
import { emitAuthTokenChange } from '@/context/auth-events';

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
  assert.match(outage[0], /^Đăng nhập cổng Giao Hàng Nhanh/);
  assert.match(outage[1], /^Tìm theo mã đơn của cửa hàng/);
  assert.ok(outage.some((s) => s.includes('không gửi lại yêu cầu qua API')));
  const file = checklistSteps(
    item({ capability: 'SETTLEMENT', channel: 'FILE', reason: 'UNVERIFIED' }) as never,
    'JT'
  );
  assert.match(file[1], /file đối soát.*J&T Express/);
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

// Round 3: every capability has its own step set. A step that changes something at the carrier
// ("act") only ever follows a check for an earlier result and a stop when that result exists, so
// a timed-out request that did reach the carrier is never done twice.
const KINDS = {
  read: ['login', 'lookup', 'handoff'],
  act: ['login', 'check', 'stop_if_found', 'act', 'record', 'handoff'],
} as const;
const STEP_SETS: Record<string, readonly string[]> = {
  ADDRESS_MAPPING: KINDS.read,
  SERVICEABILITY: KINDS.read,
  LIVE_QUOTE: KINDS.read,
  EDD_SLA: KINDS.read,
  LOOKUP_BY_REFERENCE: KINDS.read,
  LABEL: KINDS.read,
  TRACKING_POLLING: KINDS.read,
  STATUS_WEBHOOK: KINDS.read,
  CREATE_SHIPMENT: KINDS.act,
  UPDATE_SHIPMENT: KINDS.act,
  CANCEL_BEFORE_PICKUP: [
    'login',
    'check',
    'stop_if_found',
    'stop_if_blocked',
    'act',
    'record',
    'handoff',
  ],
  PICKUP: KINDS.act,
  UPDATE_COD: KINDS.act,
  REDELIVERY: KINDS.act,
  RETURN_COMMAND: KINDS.act,
  CLAIM_TICKET: KINDS.act,
  SETTLEMENT: ['login', 'download', 'keep', 'handoff', 'reconcile'],
};
const REASONS = [
  'TEMPORARILY_UNAVAILABLE',
  'ACCOUNT_NOT_VERIFIED',
  'ACCOUNT_INACTIVE',
  'OBSERVE_ONLY',
];

test('each capability has its own step set; every act is preceded by check and stop', () => {
  assert.equal(Object.keys(STEP_SETS).length, 17);
  for (const [capability, kinds] of Object.entries(STEP_SETS)) {
    const channel = capability === 'SETTLEMENT' ? 'FILE' : 'MANUAL';
    for (const carrier of ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'])
      for (const reason of [...REASONS, 'UNVERIFIED', 'PARTNER_CONFIRMATION_REQUIRED']) {
        const steps = checklist(item({ capability, channel, reason }) as never, carrier);
        assert.deepEqual(
          steps.map((s) => s.kind),
          kinds,
          `${capability} ${carrier} ${reason}`
        );
        const act = steps.findIndex((s) => s.kind === 'act');
        if (act >= 0) {
          const check = steps.findIndex((s) => s.kind === 'check');
          const stop = steps.findIndex((s) => s.kind === 'stop_if_found');
          assert.ok(check >= 0 && check < stop && stop < act, capability);
          assert.match(steps[stop].text, /^Nếu .*dừng lại/, capability);
          assert.match(steps[act].text, /^Chỉ khi /, capability);
        }
        assert.deepEqual(
          checklistSteps(item({ capability, channel, reason }) as never, carrier),
          steps.map((s) => s.text)
        );
      }
  }
});

test('the outage checklist cannot create a second waybill; webhooks are not a portal task', () => {
  const create = checklistSteps(item() as never, 'GHN');
  assert.ok(!create.some((s) => /^Thực hiện /.test(s)), 'no unconditional perform step');
  assert.ok(create.some((s) => /^Nếu đã có vận đơn.*ghi lại mã vận đơn.*dừng lại/.test(s)));
  assert.ok(create.some((s) => /^Chỉ khi chưa có vận đơn/.test(s)));
  const webhook = checklistSteps(item({ capability: 'STATUS_WEBHOOK' }) as never, 'GHN');
  assert.ok(!webhook.some((s) => /webhook|mã yêu cầu/i.test(s)), webhook.join(' | '));
  assert.ok(webhook.some((s) => /trạng thái hiện tại.*mã vận đơn/.test(s)));
  assert.ok(webhook.some((s) => s.includes('người phụ trách đơn')));
  // Read-only lookups never tell the operator to perform the capability or record a request code.
  for (const capability of [
    'ADDRESS_MAPPING',
    'SERVICEABILITY',
    'LIVE_QUOTE',
    'EDD_SLA',
    'LOOKUP_BY_REFERENCE',
    'LABEL',
    'TRACKING_POLLING',
    'STATUS_WEBHOOK',
  ]) {
    const steps = checklistSteps(item({ capability }) as never, 'GHTK');
    assert.ok(!steps.some((s) => /Thực hiện|mã yêu cầu|^Chỉ khi /.test(s)), capability);
  }
});

// Round 3: the status line arrives, then the operator closes the sheet (the caller aborts) while
// the body is still streaming. The stub honours the fetch signal the way a browser does: an abort
// errors the body stream.
function stubFetch(status: number, bodyId: string) {
  let finish!: () => void;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const fail = () => controller.error(new DOMException('aborted', 'AbortError'));
        init.signal?.addEventListener('abort', fail, { once: true });
        finish = () => {
          if (init.signal?.aborted) return;
          const body = { error: { code: 'FORBIDDEN' }, meta: { correlation_id: bodyId } };
          controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
          controller.close();
        };
      },
    });
    return new Response(stream, { status, headers: { 'x-correlation-id': 'hdr-1' } });
  }) as typeof fetch;
  return () => finish();
}

test('closing during a 403 body read keeps the header code at the status line and the body code after', async () => {
  const real = globalThis.fetch;
  try {
    const finish = stubFetch(403, 'body-403');
    const abort = new AbortController();
    const seen: [number, string | null][] = [];
    const pending = getFallback('tok-1', ID, abort.signal, (s, id) => {
      seen.push([s, id]);
      abort.abort(); // the sheet closes right after the status line
    });
    await new Promise((r) => setTimeout(r, 10));
    finish();
    assert.deepEqual(seen, [[403, 'hdr-1']]);
    assert.deepEqual(await pending, { ok: false, kind: 'forbidden', correlationId: 'body-403' });

    const finish500 = stubFetch(500, 'body-500');
    const abort500 = new AbortController();
    const other = getFallback('tok-1', ID, abort500.signal, () => abort500.abort());
    await new Promise((r) => setTimeout(r, 10));
    finish500();
    assert.equal(await other, null, 'any other answer read after close is dropped');
  } finally {
    globalThis.fetch = real;
  }
});

test('the 403 lock is keyed by token and account, cleared by auth changes, never written for another token', () => {
  const OTHER = '00000000-0000-4000-8000-000000000002';
  emitAuthTokenChange('tok-1');
  lockFallback('tok-1', ID, 'hdr-1');
  fillFallbackLock('tok-1', ID, 'body-403');
  assert.deepEqual(readFallbackLock('tok-1', ID), { correlationId: 'body-403' });
  assert.deepEqual(readFallbackLock('tok-1', ID.toUpperCase()), { correlationId: 'body-403' });
  lockFallback('tok-1', ID, 'later');
  assert.equal(
    readFallbackLock('tok-1', ID)?.correlationId,
    'body-403',
    'first lock keeps its code'
  );
  assert.equal(readFallbackLock('tok-1', OTHER), null, 'another account is not locked');
  assert.equal(readFallbackLock('tok-2', ID), null, 'another token never sees the lock');
  fillFallbackLock('tok-1', OTHER, 'body-x');
  assert.equal(readFallbackLock('tok-1', OTHER), null, 'a body code never creates a lock');

  emitAuthTokenChange('tok-2');
  assert.equal(readFallbackLock('tok-1', ID), null, 'an auth change clears every lock');
  lockFallback('tok-1', ID, 'late-403');
  fillFallbackLock('tok-1', ID, 'late-body');
  assert.equal(readFallbackLock('tok-1', ID), null, 'a late 403 for the old token never writes');
  lockFallback('tok-2', ID, null);
  assert.deepEqual(readFallbackLock('tok-2', ID), { correlationId: null });
  lockFallback('tok-2', ID, 'hdr-2');
  assert.deepEqual(readFallbackLock('tok-2', ID), { correlationId: 'hdr-2' });
  emitAuthTokenChange(null);
  assert.equal(readFallbackLock('tok-2', ID), null, 'sign-out clears the lock');
});
