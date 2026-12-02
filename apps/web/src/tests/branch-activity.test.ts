import * as assert from 'node:assert';
import type { BranchActivityItem } from '@shipde/contracts';
import { BranchActivityError, fetchBranchActivity } from '@/features/branch-activity/api';
import { fieldChanges, formatOccurredAt } from '@/features/branch-activity/format';

// FEAT-COM-07 Slice B: response envelope checks and display of recorded evidence.
const item: BranchActivityItem = {
  id: '6f1c1b1e-1111-4222-8333-944444444444',
  action: 'BRANCH_DEACTIVATED',
  actor_id: '7a2d2c2f-1111-4222-8333-955555555555',
  occurred_at: '2026-12-01T17:30:05.000Z',
  correlation_id: 'origin-correlation',
  before: { status: 'ACTIVE' },
  after: { status: 'INACTIVE' },
  change: 'recorded',
  protected_changes: false,
};

const realFetch = globalThis.fetch;
let requested = '';
function respond(status: number, body: unknown) {
  globalThis.fetch = (async (url: string) => {
    requested = url;
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

async function failure(): Promise<BranchActivityError> {
  try {
    await fetchBranchActivity('token', 'branch-1', null);
  } catch (error) {
    assert.ok(error instanceof BranchActivityError);
    return error;
  }
  throw new Error('expected a failure');
}

async function run() {
  respond(200, {
    success: true,
    data: { items: [item], next_cursor: 'next-1' },
    meta: { correlation_id: 'get-1' },
  });
  const page = await fetchBranchActivity('token', 'branch-1', 'cursor/1');
  assert.deepStrictEqual(page, { items: [item], nextCursor: 'next-1', correlationId: 'get-1' });
  assert.match(requested, /\/api\/v1\/branches\/branch-1\/activity\?limit=25&cursor=cursor%2F1$/);

  // A changed or incomplete envelope is not shown as history.
  for (const data of [
    { items: [{ ...item, action: 'BRANCH_DELETED' }], next_cursor: null },
    { items: [{ ...item, before: { address: 'x' } }], next_cursor: null },
    { items: [{ ...item, occurred_at: 'not-a-date' }], next_cursor: null },
    { items: 'none', next_cursor: null },
  ]) {
    respond(200, { success: true, data, meta: { correlation_id: 'get-2' } });
    const error = await failure();
    assert.strictEqual(error.kind, 'unavailable');
    assert.strictEqual(error.correlationId, 'get-2');
  }

  // Status decides the recovery; server text never becomes the message.
  const cases: [number, string][] = [
    [400, 'invalid_page'],
    [401, 'session'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ];
  for (const [status, kind] of cases) {
    respond(status, {
      error: { code: 'X', message: 'internal diagnostic' },
      meta: { correlation_id: `c-${status}` },
    });
    const error = await failure();
    assert.strictEqual(error.kind, kind);
    assert.strictEqual(error.correlationId, `c-${status}`);
    assert.ok(!error.message.includes('internal diagnostic'));
  }
  globalThis.fetch = realFetch;

  // 17:30 UTC is 00:30 the next day in Asia/Ho_Chi_Minh.
  assert.match(formatOccurredAt(item.occurred_at), /00:30:05/);
  assert.match(formatOccurredAt(item.occurred_at), /02\/12\/2026/);
  assert.deepStrictEqual(fieldChanges(item), [
    { field: 'Trạng thái', before: 'Đang hoạt động', after: 'Tạm ngưng' },
  ]);
  assert.deepStrictEqual(
    fieldChanges({ ...item, action: 'BRANCH_CREATED', before: null, after: { is_default: true } }),
    [{ field: 'Chi nhánh mặc định', before: null, after: 'Mặc định' }]
  );
  assert.deepStrictEqual(fieldChanges({ ...item, after: null, change: 'protected' }), []);
  console.log('branch-activity: all checks passed');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
