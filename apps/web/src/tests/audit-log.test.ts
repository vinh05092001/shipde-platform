import * as assert from 'node:assert';
import type { AuditLogItem } from '@shipde/contracts';
import {
  AuditLogError,
  auditQuery,
  decodePage,
  fetchAuditLogs,
  isDateTime,
  validFilter,
} from '@/features/audit-log/api';
import { mergeUnique } from '@/features/audit-log/useAuditLog';

// FEAT-ADM-03 Slice B: closed decoding of the A1 list, failure mapping and filter shapes.
const item: AuditLogItem = {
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
  ok([{ ...item, before: { status: 'ACTIVE' } }]), // A2 field: not part of A1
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
assert.equal(isDateTime('2026-12-02T23:59:60Z'), false);
assert.equal(isDateTime('2024-02-29T00:00:00Z'), true);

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
    respond(502, null);
    assert.equal((await failure(null)).kind, 'unavailable');

    assert.deepEqual(
      mergeUnique([item], [item, { ...item, id: '6f1c1b1e-1111-4222-8333-944444444445' }]).length,
      2
    );
    console.log('audit-log.test.ts: all assertions passed');
  } finally {
    globalThis.fetch = realFetch;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
