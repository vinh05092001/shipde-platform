import * as assert from 'node:assert';
import type { BranchActivityItem } from '@shipde/contracts';
import { BranchActivityError, fetchBranchActivity } from '@/features/branch-activity/api';
import { fieldChanges, formatOccurredAt } from '@/features/branch-activity/format';
import { mergeUnique } from '@/features/branch-activity/useBranchActivity';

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
  // Exit non-zero if the checks never reach the end (for example a body read that never settles).
  process.exitCode = 1;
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
    { items: [{ ...item, actor_id: 'employee@example.test' }], next_cursor: null },
    { items: [{ ...item, occurred_at: '2026-12-01' }], next_cursor: null },
    { items: [{ ...item, id: 'not-a-uuid' }], next_cursor: null },
    { items: [{ ...item, actor_name: 'x' }], next_cursor: null },
    { items: [item], next_cursor: null, total: 1 },
  ]) {
    respond(200, { success: true, data, meta: { correlation_id: 'get-2' } });
    const error = await failure();
    assert.strictEqual(error.kind, 'unavailable');
    assert.strictEqual(error.correlationId, 'get-2');
  }

  // The A1 envelope, data and meta objects are closed.
  for (const body of [
    {
      success: true,
      data: { items: [], next_cursor: null },
      meta: { correlation_id: 'get-2' },
      x: 1,
    },
    {
      success: true,
      data: { items: [], next_cursor: null },
      meta: { correlation_id: 'get-2', y: 1 },
    },
  ]) {
    respond(200, body);
    assert.strictEqual((await failure()).kind, 'unavailable');
  }

  // A denial acts on its status at once, even while its body is still streaming.
  globalThis.fetch = (async () =>
    new Response(new ReadableStream({ start() {} }), {
      status: 403,
      headers: { 'x-correlation-id': 'header-403' },
    })) as typeof fetch;
  const started = Date.now();
  const denied = await failure();
  assert.strictEqual(denied.kind, 'forbidden');
  assert.ok(Date.now() - started < 1000, 'denial must not wait for the body');
  assert.strictEqual((await denied.details)?.correlationId, 'header-403');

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
    // Access failures report at once; their body correlation follows through `details`.
    const settled = error.details ? await error.details : error;
    assert.strictEqual(settled.kind, kind);
    assert.strictEqual(settled.correlationId, `c-${status}`);
    assert.ok(!settled.message.includes('internal diagnostic'));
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
  const second = { ...item, id: '6f1c1b1e-1111-4222-8333-944444444445' };
  assert.deepStrictEqual(
    mergeUnique([item], [second, second, item]).map((entry) => entry.id),
    [item.id, second.id]
  );
  console.log('branch-activity: all checks passed');
  process.exitCode = 0;
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
