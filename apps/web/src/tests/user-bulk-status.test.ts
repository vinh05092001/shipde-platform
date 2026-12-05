import * as assert from 'node:assert';
import {
  BulkStatusError,
  loadCanManageUsers,
  postBulkStatus,
} from '@/components/users/bulk-status/bulk-status-api';
import {
  createBulkStatusCommand,
  reasonProblem,
} from '@/components/users/bulk-status/bulk-status-command';
import {
  adoptBulkSession,
  parkBulkSession,
  readBulkSession,
  writeBulkSession,
} from '@/components/users/bulk-status/bulk-status-store';

// FEAT-COM-03 B1 round-1 review: decoder, permission read, reason length and session store.
const A = 'a0000000-0000-4000-8000-00000000000a';
const ROLE = 'f0000000-0000-4000-8000-00000000000f';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let answers: Response[] = [];
globalThis.fetch = (async () => answers.shift()!) as typeof fetch;

const item = (ok: boolean) =>
  ok
    ? { id: A, status: 'SUCCEEDED', data: { id: A, status: 'active' } }
    : { id: A, status: 'FAILED', error: { code: 'ITEM_NOT_FOUND', message: 'x' } };
const batch = (results: unknown[], over: Record<string, unknown> = {}) => ({
  data: {
    batch_id: 'd0000000-0000-4000-8000-000000000009',
    entity_type: 'users',
    action: 'activate',
    total_count: 1,
    success_count: 1,
    failure_count: 0,
    is_partial_failure: false,
    results,
    succeeded_ids: [A],
    failed_ids: [],
    ...over,
  },
  meta: { correlation_id: 'corr-1' },
});

async function decode(body: unknown): Promise<string> {
  const command = createBulkStatusCommand('activate', [{ id: A, name: 'A' }], '')!;
  answers = [json(200, body)];
  try {
    await postBulkStatus('t', command, new AbortController().signal, () => undefined);
    return 'ok';
  } catch (error) {
    return error instanceof BulkStatusError ? error.kind : 'thrown';
  }
}

async function canManage(profile: Record<string, unknown>, status = 200): Promise<string> {
  const roles = [
    { id: 'r-o', code: 'OWNER', is_system: true, permissions: [{ code: 'iam:manage_users' }] },
    { id: ROLE, code: null, is_system: false, permissions: [{ code: 'iam:manage_users' }] },
  ];
  answers = [json(status, { data: profile }), json(200, { data: { roles } })];
  try {
    const allowed = await loadCanManageUsers('t', new AbortController().signal, () => undefined);
    return String(allowed);
  } catch (error) {
    return error instanceof BulkStatusError ? error.kind : 'thrown';
  }
}

async function run() {
  // 1. Exactly one outcome per sent id, and a UUID batch_id.
  assert.strictEqual(await decode(batch([item(true)])), 'ok');
  const twice = batch([item(true), item(false)], {
    total_count: 2,
    failure_count: 1,
    is_partial_failure: true,
    failed_ids: [A],
  });
  assert.strictEqual(await decode(twice), 'unavailable', 'one id as SUCCEEDED and FAILED');
  assert.strictEqual(await decode(batch([item(true)], { batch_id: '' })), 'unavailable');
  assert.strictEqual(await decode(batch([item(true)], { batch_id: 'b-1' })), 'unavailable');

  // 3. custom_role_id is a UUID or null; anything else denies. 5. A 401 is a sign-out.
  assert.strictEqual(await canManage({ role: 'OWNER', custom_role_id: null }), 'true');
  assert.strictEqual(await canManage({ role: 'ACCOUNTANT', custom_role_id: ROLE }), 'true');
  assert.strictEqual(await canManage({ role: 'OWNER', custom_role_id: '' }), 'false');
  assert.strictEqual(await canManage({ role: 'OWNER', custom_role_id: 'r-o' }), 'false');
  assert.strictEqual(await canManage({ role: 'OWNER' }), 'false', 'missing key denies');
  assert.strictEqual(await canManage({}, 401), 'unauthenticated');

  // 7. The API counts UTF-16 code units of the trimmed reason (bulk.dto.ts: reason.length > 500).
  assert.strictEqual(reasonProblem(`  ${'a'.repeat(500)}  `), null);
  assert.strictEqual(reasonProblem(`${'a'.repeat(499)}\u{1F600}`), 'too_long');
  assert.strictEqual(reasonProblem(`${'a'.repeat(498)}\u{1F600}`), null);

  // 4. The store keeps only the lock and the frozen command across an unmount, per token.
  const command = createBulkStatusCommand('activate', [{ id: A, name: 'A' }], '')!;
  const locked = new BulkStatusError('forbidden', 'c');
  adoptBulkSession('t1');
  writeBulkSession('t1', (s) => ({ ...s, allowed: true, selected: [A], command, locked }));
  parkBulkSession('t1');
  adoptBulkSession('t1');
  const kept = readBulkSession();
  assert.deepStrictEqual(
    [kept.command, kept.locked, kept.allowed, kept.selected],
    [command, locked, false, []]
  );
  writeBulkSession('t0', (s) => ({ ...s, locked: null }));
  assert.strictEqual(readBulkSession().locked, locked, 'another token never writes');
  adoptBulkSession(null);
  adoptBulkSession('t1');
  assert.deepStrictEqual([readBulkSession().command, readBulkSession().locked], [null, null]);
  console.log('✅ FEAT-COM-03 B1 bulk status unit tests passed');
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
