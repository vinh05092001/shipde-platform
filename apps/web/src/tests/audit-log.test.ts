import * as assert from 'node:assert';
import {
  AuditLogError,
  type AuditEntry,
  auditFilterParams,
  auditQuery,
  decodePage,
  fetchAuditLogs,
  isDateTime,
  readAuditFilters,
  validFilter,
} from '@/features/audit-log/api';
import { mergeUnique } from '@/features/audit-log/useAuditLog';
import { auditActionLabel } from '@/features/audit-log/labels';
import { formatOccurredAt } from '@/features/branch-activity/format';

assert.equal(auditActionLabel('support_access.request'), 'Truy cập cửa hàng qua quyền hỗ trợ');
assert.equal(auditActionLabel('BRANCH_DEACTIVATED'), 'Tạm ngưng chi nhánh');
for (const unknown of ['future.action', 'constructor', 'toString']) {
  assert.equal(auditActionLabel(unknown), undefined);
}

// FEAT-ADM-03 Slice B: closed decoding of the A1 and A2 lists, failure mapping and filter shapes.
const item: AuditEntry = {
  id: '6f1c1b1e-1111-4222-8333-944444444444',
  occurred_at: '2026-12-02T08:15:30.123456Z',
  action: 'BRANCH_DEACTIVATED',
  entity_type: 'Branch',
  entity_id: '11111111-aaaa-4bbb-8ccc-000000000001',
  actor_user_id: null,
};
const ok = (
  items: unknown[],
  next: string | null = null,
  meta: unknown = { correlation_id: 'g' }
) => ({
  success: true,
  data: { items, next_cursor: next },
  meta,
});

// A1 shape decodes; every off-contract variant is refused.
assert.deepEqual(decodePage(ok([item], 'c1')), {
  items: [item],
  nextCursor: 'c1',
  correlationId: 'g',
});
for (const bad of [
  ok([{ ...item, before: { status: 'ACTIVE' } }]), // part of the A2 fields: neither shape
  ok([{ ...item, entity_id: 'free text 0901234567' }]),
  ok([{ ...item, actor_user_id: 'system' }]),
  ok([{ ...item, occurred_at: '2026-02-30T00:00:00.000000Z' }]),
  ok([{ ...item, action: 'a..b' }]),
  ok([{ ...item, entity_type: 'auth//login' }]),
  ok([item], null, { correlation_id: 'has space' }),
  ok([item], null, { correlation_id: 'g', page: 1 }),
  ok([], 'c1'),
  { ...ok([item]), extra: true },
  { ...ok([item]), success: false },
]) {
  assert.equal(decodePage(bad), null, JSON.stringify(bad));
}

// A2 shape (masked before/after + protected_changes) decodes exactly as A2's OpenAPI defines it.
const a2: AuditEntry = {
  ...item,
  entity_type: 'User',
  before: { status: 'ACTIVE', store_scopes: ['*'], custom_role_id: null, is_default: true },
  after: { status: 'DISABLED', store_scopes: [], custom_role_id: null, is_default: false },
  protected_changes: true,
};
const a2Empty: AuditEntry = {
  ...item,
  id: '6f1c1b1e-1111-4222-8333-944444444445',
  before: null,
  after: null,
  protected_changes: false,
};
assert.deepEqual(decodePage(ok([a2, a2Empty], 'c2')), {
  items: [a2, a2Empty],
  nextCursor: 'c2',
  correlationId: 'g',
});
const hundred = Array.from({ length: 100 }, () => '*');
assert.ok(decodePage(ok([{ ...a2, after: { store_scopes: hundred } }])));
for (const bad of [
  ok([{ ...a2, extra: 1 }]), // still closed
  ok([{ ...a2, protected_changes: undefined }]), // all three A2 fields or none
  ok([{ ...a2, after: undefined }]),
  ok([{ ...a2, protected_changes: 'true' }]),
  ok([{ ...a2, protected_changes: null }]),
  ok([{ ...a2, before: {} }]), // minProperties 1
  ok([{ ...a2, before: [] }]),
  ok([{ ...a2, before: 'ACTIVE' }]),
  ok([{ ...a2, after: { status: 1 } }]),
  ok([{ ...a2, after: { status: { nested: true } } }]),
  ok([{ ...a2, after: { store_scopes: [1] } }]),
  ok([{ ...a2, after: { store_scopes: [null] } }]),
  ok([{ ...a2, after: { store_scopes: [...hundred, '*'] } }]), // maxItems 100
  ok([item, a2]), // one contract per answer
]) {
  assert.equal(decodePage(bad), null, JSON.stringify(bad));
}

assert.equal(isDateTime('2026-12-02T23:59:60Z'), false);
assert.equal(isDateTime('2024-02-29T00:00:00Z'), true);
// Strict RFC 3339 (D10.2): offset hour 00-23 and minute 00-59, a real calendar in every year
// 0000-9999 (0000 and 2000 are leap years, 1900 is not), second 00-59.
for (const v of [
  '2026-12-02T08:15:30+00:00',
  '2026-12-02T08:15:30-23:59',
  '0000-02-29T00:00:00Z',
  '2000-02-29T00:00:00.123456Z',
  '9999-12-31T23:59:59.999999+14:00',
])
  assert.equal(isDateTime(v), true, v);
for (const v of [
  '2026-12-02T08:15:30+00:60',
  '2026-12-02T08:15:30+24:00',
  '2026-12-02T08:15:30-99:99',
  '1900-02-29T00:00:00Z',
  '2026-13-01T00:00:00Z',
  '2026-12-02T24:00:00Z',
  '2026-12-02T08:60:00Z',
  '2026-12-02t08:15:30z',
  '+02026-12-02T08:15:30Z',
])
  assert.equal(isDateTime(v), false, v);
// An answer whose time cannot be shown is off-contract, never a crash while rendering.
assert.equal(decodePage(ok([{ ...item, occurred_at: '2026-12-02T08:15:30+00:60' }])), null);
assert.equal(
  decodePage(ok([{ ...a2, occurred_at: '2026-12-02T08:15:30+24:00' }])),
  null,
  'A2 items use the same time check'
);
for (const v of ['2026-12-02T08:15:30+00:00', '0000-02-29T00:00:00Z', '9999-12-31T23:59:59-23:59'])
  assert.doesNotThrow(() => formatOccurredAt(v), v);

// Filter shapes mirror the A1 query validation.
for (const v of ['Branch', 'auth/login', 'carrier_account'])
  assert.ok(validFilter(v, 'entity_type'));
for (const v of ['BRANCH_UPDATED', 'carrier.connect.accepted']) assert.ok(validFilter(v, 'action'));
for (const v of ['auth//login', '/auth', 'a b', 'x'.repeat(65)])
  assert.equal(validFilter(v, 'entity_type'), false, v);
for (const v of ['a..b', '.a', 'b;drop', 'x'.repeat(129)])
  assert.equal(validFilter(v, 'action'), false, v);
assert.equal(
  auditQuery({ entityType: 'Branch', action: null }, 'c1').toString(),
  'limit=25&entity_type=Branch&cursor=c1'
);

// Failures: the status line decides; 401/403 lock before the body is read.
const realFetch = globalThis.fetch;
let requested = '';
function respond(status: number, body: unknown, bodyRead?: () => void) {
  globalThis.fetch = (async (url: string) => {
    requested = url;
    const response = new Response(JSON.stringify(body), { status });
    if (bodyRead) {
      const json = response.json.bind(response);
      response.json = () => {
        bodyRead();
        return json();
      };
    }
    return response;
  }) as typeof fetch;
}
async function failure(cursor: string | null, onLock: (e: AuditLogError) => void = () => {}) {
  try {
    await fetchAuditLogs('t', { entityType: null, action: null }, cursor, onLock);
  } catch (error) {
    assert.ok(error instanceof AuditLogError);
    return error;
  }
  throw new Error('expected a failure');
}

void (async () => {
  try {
    respond(200, ok([item]));
    const page = await fetchAuditLogs(
      't',
      { entityType: null, action: 'BRANCH_DEACTIVATED' },
      null,
      () => {}
    );
    assert.equal(page.items.length, 1);
    assert.ok(requested.endsWith('/api/v1/audit-logs?limit=25&action=BRANCH_DEACTIVATED'));

    for (const [status, kind] of [
      [401, 'session'],
      [403, 'forbidden'],
    ] as const) {
      let read = false;
      let locked: AuditLogError | null = null;
      respond(status, { error: { code: 'X' } }, () => (read = true));
      const error = await failure(null, (e) => (locked = e));
      assert.equal(error.kind, kind);
      assert.equal(locked, error);
      assert.equal(read, false, `${status} must lock without reading the body`);
    }
    const badField = {
      error: { fields: [{ field: 'action', code: 'INVALID_FORMAT' }] },
      meta: { correlation_id: 'v' },
    };
    respond(400, badField);
    const refused = await failure(null);
    assert.deepEqual([refused.kind, refused.correlationId], ['invalid_filter', 'v']);
    respond(400, badField);
    assert.equal((await failure('c1')).kind, 'invalid_page');
    respond(200, ok([{ ...item, extra: 1 }]));
    assert.equal((await failure(null)).kind, 'unavailable');
    respond(200, ok([a2]));
    assert.deepEqual(
      (await fetchAuditLogs('t', { entityType: null, action: null }, null, () => {})).items,
      [a2]
    );
    respond(502, null);
    assert.equal((await failure(null)).kind, 'unavailable');

    assert.deepEqual(
      mergeUnique([item], [item, { ...item, id: '6f1c1b1e-1111-4222-8333-944444444445' }]).length,
      2
    );
    // The page address restores only well-formed filters and keeps unrelated parameters.
    assert.deepEqual(readAuditFilters('?entity_type=Branch&action=auth.login&tab=x'), {
      entityType: 'Branch',
      action: 'auth.login',
    });
    assert.deepEqual(readAuditFilters('?entity_type=auth%2F%2Flogin&action='), {
      entityType: null,
      action: null,
    });
    assert.equal(
      auditFilterParams({ entityType: null, action: 'X' }, '?tab=x&entity_type=Old').toString(),
      'tab=x&action=X'
    );
    console.log('audit-log.test.ts: all assertions passed');
  } finally {
    globalThis.fetch = realFetch;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
