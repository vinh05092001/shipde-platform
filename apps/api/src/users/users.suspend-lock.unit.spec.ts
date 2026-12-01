import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { UsersService } from './users.service';

/**
 * BR-USR-01 across entry points. Suspension, deactivation and demotion take the merchant lock
 * POST /bulk-actions takes, then re-check the actor and lock and re-read the target before any
 * write. The fake records statement order and lets a "concurrent commit" land while the merchant
 * lock waits. Real two-connection proof is bulk-owner-races.supertest.spec.ts.
 */
function setup(onMerchantLock: (state: ReturnType<typeof rows>) => void = () => {}) {
  const state = rows();
  const log: string[] = [];
  const db = {
    user: {
      findFirst: ({ where }: { where: { id: string } }) =>
        state.users.find((u) => u.id === where.id) ?? null,
      count: ({ where }: { where: { status: { in: string[] }; id?: { not: string } } }) => {
        log.push('COUNT_OWNERS');
        return state.users.filter(
          (u) => u.role === 'OWNER' && where.status.in.includes(u.status) && u.id !== where.id?.not
        ).length;
      },
      update: ({ where, data }: { where: { id: string }; data: object }) => {
        log.push('UPDATE');
        return Object.assign(state.users.find((u) => u.id === where.id) ?? {}, data, {
          created_at: new Date(),
          updated_at: new Date(),
        });
      },
    },
    auditLog: { create: () => log.push('AUDIT') },
    $queryRaw: (sql: TemplateStringsArray, ...values: string[]) => {
      const query = sql.join('?');
      if (query.includes('FROM merchants')) {
        log.push('LOCK_MERCHANT');
        onMerchantLock(state);
        return [];
      }
      log.push(query.includes('FOR UPDATE') ? 'LOCK_TARGET' : 'READ_GRANTOR');
      return state.users.filter((u) => u.id === values[0]).map((u) => ({ ...u }));
    },
    $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  const sessions = { revokeTargetUserSessions: async () => log.push('REVOKE') };
  const rbac = {
    lockAndAuthorizeActor: async (tx: typeof db, actor: { userId: string }) => {
      log.push('LOCK_ACTOR');
      const row = tx.user.findFirst({ where: { id: actor.userId } });
      if (row?.status !== 'active') throw new CanonicalApiException(403, 'FORBIDDEN', 'revoked');
      return { actorSnapshot: { ...actor, role: row.role } };
    },
  };
  const service = new UsersService(db as never, sessions as never, rbac as never);
  const actor = { userId: state.actor.id, merchantId: state.merchant_id, role: 'OWNER' };
  const calls = {
    suspend: () => service.suspendUser(state.target.id, { reason: 'Rotation' }, actor, '', 'c'),
    deactivate: () => service.deactivateUser(state.target.id, { reason: 'Left' }, actor, '', 'c'),
    demote: () =>
      service.updateUser(state.target.id, { role: 'OPS_CSKH' } as never, actor, '', 'c'),
    promote: () => service.updateUser(state.target.id, { role: 'OWNER' } as never, actor, '', 'c'),
  };
  return { state, log, calls };
}

function rows() {
  const merchant_id = randomUUID();
  const owner = () => ({ id: randomUUID(), merchant_id, role: 'OWNER', status: 'active' });
  const actor = owner();
  const target = owner();
  return { merchant_id, actor, target, users: [actor, target] };
}

const rejectsWith = (code: string) => (err: unknown) =>
  err instanceof CanonicalApiException && err.code === code;

for (const path of ['suspend', 'deactivate', 'demote'] as const) {
  test(`BR-USR-01 ${path}: merchant lock, actor re-check and target lock precede any write`, async () => {
    const { log, calls } = setup();
    await calls[path]();
    assert.deepEqual(log.filter((entry) => entry !== 'READ_GRANTOR').slice(0, 4), [
      'LOCK_MERCHANT',
      'LOCK_ACTOR',
      'LOCK_TARGET',
      'COUNT_OWNERS',
    ]);
    assert.ok(log.indexOf('UPDATE') > log.indexOf('COUNT_OWNERS'));
  });

  test(`BR-USR-01 ${path}: a caller suspended while queued is rejected with no write`, async () => {
    const { state, log, calls } = setup((s) => (s.actor.status = 'suspended'));
    await assert.rejects(calls[path](), rejectsWith('FORBIDDEN'));
    assert.equal(state.target.status, 'active');
    assert.equal(state.target.role, 'OWNER');
    assert.deepEqual(
      log.filter((entry) => ['UPDATE', 'REVOKE', 'AUDIT'].includes(entry)),
      []
    );
  });
}

test('BR-USR-04 suspend re-reads the target status under the lock', async () => {
  const { state, log, calls } = setup((s) => (s.target.status = 'disabled'));
  await assert.rejects(calls.suspend(), rejectsWith('INVALID_STATUS_TRANSITION'));
  assert.equal(state.target.status, 'disabled');
  assert.ok(!log.includes('UPDATE'));
});

test('BR-USR-05 a role grant is checked against the caller as it is under the lock', async () => {
  // The caller loses OWNER (keeping iam:manage_users) while the PATCH waits for the lock.
  const { state, log, calls } = setup((s) => (s.actor.role = 'OPS_CSKH'));
  state.target.role = 'OPS_CSKH';
  await assert.rejects(calls.promote(), rejectsWith('FORBIDDEN'));
  assert.equal(state.target.role, 'OPS_CSKH');
  assert.ok(!log.includes('UPDATE'));
});

test('PATCH /users/:id/scopes forwards the session so the locked re-check can see a revocation', async () => {
  const { UsersController } = await import('./users.controller');
  const seen: { sessionId?: string }[] = [];
  const users = { updateUserScopes: async (...args: unknown[]) => seen.push(args[3] as never) };
  const controller = new UsersController(users as never);
  const req = { userId: randomUUID(), merchantId: randomUUID(), sessionId: randomUUID() };
  await controller.updateUserScopes(randomUUID(), { store_scopes: [] } as never, req);
  assert.equal(seen[0]?.sessionId, req.sessionId);
});
