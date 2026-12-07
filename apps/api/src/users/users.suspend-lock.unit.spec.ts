import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { UsersService } from './users.service';
import { SYSTEM_ROLES } from '../rbac/rbac.constants';
import type { UpdateUserDto } from './users.dto';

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
    auditLog: {
      create: ({ data }: { data: { old_value: object; new_value: object } }) => {
        state.audits.push(data);
        log.push('AUDIT');
      },
    },
    rolePermission: {
      findMany: ({ where }: { where: { role_id: string } }) =>
        state.roles
          .find((r) => r.id === where.role_id)
          ?.permissions.map((code) => ({
            permission: { code },
          })),
    },
    $queryRaw: (sql: TemplateStringsArray, ...values: string[]) => {
      const query = sql.join('?');
      if (query.includes('FROM merchants')) {
        log.push('LOCK_MERCHANT');
        onMerchantLock(state);
        return [];
      }
      if (query.includes('FROM roles')) {
        assert.match(query, /FOR (SHARE|UPDATE)/);
        log.push('LOCK_ROLE');
        assert.match(
          query,
          query.includes('merchant_id IS NULL') ? /AND is_system/ : /AND NOT is_system/
        );
        return state.roles.filter((r) =>
          query.includes('merchant_id IS NULL')
            ? r.system && r.code === values[0]
            : !r.system && r.id === values[0] && r.merchant === values[1]
        );
      }
      log.push(query.includes('FOR UPDATE') ? 'LOCK_TARGET' : 'READ_GRANTOR');
      return state.users
        .filter((u) => u.id === values[0] && u.merchant_id === values[1])
        .map((u) => ({ ...u }));
    },
    $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  const sessions = { revokeTargetUserSessions: async () => log.push('REVOKE') };
  const rbac = {
    lockAndAuthorizeActor: async (tx: typeof db, actor: { userId: string }, required: string[]) => {
      log.push('LOCK_ACTOR');
      const row = tx.user.findFirst({ where: { id: actor.userId } });
      if (row?.status !== 'active' || !required.every((code) => state.permissions.includes(code))) {
        throw new CanonicalApiException(403, 'FORBIDDEN', 'revoked');
      }
      return {
        actorSnapshot: { ...actor, role: row.role, ...state.assurance },
        permSet: new Set(state.permissions),
      };
    },
  };
  const service = new UsersService(db as never, sessions as never, rbac as never);
  const actor = {
    userId: state.actor.id,
    merchantId: state.merchant_id,
    role: 'OWNER',
    sessionId: randomUUID(),
  };
  const calls = {
    suspend: () => service.suspendUser(state.target.id, { reason: 'Rotation' }, actor, '', 'c'),
    deactivate: () => service.deactivateUser(state.target.id, { reason: 'Left' }, actor, '', 'c'),
    demote: () =>
      service.updateUser(state.target.id, { role: 'OPS_CSKH' } as never, actor, '', 'c'),
    promote: () => service.updateUser(state.target.id, { role: 'OWNER' } as never, actor, '', 'c'),
    patch: (body: UpdateUserDto) => service.updateUser(state.target.id, body, actor, '', 'c'),
  };
  return { state, log, calls };
}

function rows() {
  const merchant_id = randomUUID();
  const owner = () => ({
    id: randomUUID(),
    merchant_id,
    role: 'OWNER',
    status: 'active',
    custom_role_id: null as string | null,
    warehouse_scopes: [] as string[],
  });
  const actor = owner();
  const target = owner();
  const roles = SYSTEM_ROLES.map((r) => ({
    id: randomUUID() as string,
    system: true,
    merchant: null as string | null,
    code: r.code as string | null,
    permissions: [...r.permissions],
  }));
  const custom = {
    id: randomUUID(),
    system: false,
    merchant: merchant_id,
    code: null,
    permissions: ['order:view'],
  };
  roles.push(custom);
  const permissions = [...SYSTEM_ROLES.find((r) => r.code === 'OWNER')!.permissions];
  const assurance = { authAssurance: 'MFA', mfaVerifiedAt: new Date() };
  const audits: { old_value: object; new_value: object }[] = [];
  return {
    merchant_id,
    actor,
    target,
    users: [actor, target],
    roles,
    custom,
    permissions,
    assurance,
    audits,
  };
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

test('PATCH assigns, preserves, replaces and clears a tenant custom role in the response and audit', async () => {
  const { state, calls, log } = setup();
  state.target.role = 'WAREHOUSE';
  const roleId = state.custom.id;
  const replacement = { ...state.custom, id: randomUUID() };
  state.roles.push(replacement);
  for (const [body, before, after] of [
    [{ custom_role_id: roleId }, null, roleId],
    [{ full_name: 'Team member' }, roleId, roleId],
    [{ custom_role_id: replacement.id }, roleId, replacement.id],
    [{ custom_role_id: null }, replacement.id, null],
  ] as const) {
    const result = await calls.patch(body);
    assert.equal(state.target.custom_role_id, after);
    assert.equal(result.data.custom_role_id, after);
    const audit = state.audits.at(-1);
    assert.ok(audit && 'custom_role_id' in audit.old_value && 'custom_role_id' in audit.new_value);
    assert.equal(audit.old_value.custom_role_id, before);
    assert.equal(audit.new_value.custom_role_id, after);
  }
  assert.ok(log.indexOf('LOCK_ROLE') > log.indexOf('LOCK_TARGET'));
  assert.ok(log.indexOf('UPDATE') > log.indexOf('LOCK_ROLE'));
});

test('PATCH compares the requested built-in role and null fallback to live permissions', async () => {
  const { state, calls, log } = setup((s) => {
    s.permissions = ['iam:manage_users', 'order:view'];
  });
  state.target.role = 'WAREHOUSE';
  await assert.rejects(
    calls.patch({ role: 'OPS_CSKH' }),
    rejectsWith('PRIVILEGE_ESCALATION_DENIED')
  );
  state.target.custom_role_id = state.custom.id;
  await assert.rejects(
    calls.patch({ custom_role_id: null }),
    rejectsWith('PRIVILEGE_ESCALATION_DENIED')
  );
  assert.equal(state.target.custom_role_id, state.custom.id);
  assert.ok(!log.includes('UPDATE') && !log.includes('AUDIT'));
});

test('PATCH accepts only merchant membership roles and tenant-owned custom role IDs', async () => {
  const { state, calls, log } = setup();
  state.custom.merchant = randomUUID();
  await assert.rejects(calls.patch({ role: 'PLATFORM_ADMIN' }), rejectsWith('VALIDATION_ERROR'));
  await assert.rejects(calls.patch({ custom_role_id: 'invalid' }), rejectsWith('VALIDATION_ERROR'));
  for (const id of [state.custom.id, randomUUID(), state.roles[0].id]) {
    await assert.rejects(calls.patch({ custom_role_id: id }), rejectsWith('FORBIDDEN'));
  }
  assert.ok(!log.includes('UPDATE') && !log.includes('AUDIT'));
});

test('PATCH authorizes a sensitive custom grant with the locked session assurance', async () => {
  const { state, calls, log } = setup();
  state.target.role = 'OPS_CSKH';
  state.custom.permissions = ['iam:grant_action_permission'];
  state.assurance.mfaVerifiedAt = new Date(0);
  await assert.rejects(
    calls.patch({ custom_role_id: state.custom.id }),
    rejectsWith('MFA_FRESH_AUTH_REQUIRED')
  );
  assert.ok(!log.includes('UPDATE') && !log.includes('AUDIT'));
  state.assurance.mfaVerifiedAt = new Date();
  await calls.patch({ custom_role_id: state.custom.id });
  assert.equal(state.target.custom_role_id, state.custom.id);
});

test('PATCH uses the locked target membership to authorize combined role and scope changes', async () => {
  const { state, calls, log } = setup((s) => {
    s.target.warehouse_scopes = ['north'];
    s.actor.role = 'OPS_CSKH';
    s.permissions = ['iam:manage_users', 'order:view'];
  });
  state.target.role = 'OPS_CSKH';
  await assert.rejects(
    calls.patch({ custom_role_id: state.custom.id }),
    rejectsWith('PRIVILEGE_ESCALATION_DENIED')
  );
  assert.ok(!log.includes('UPDATE'));
  const result = await calls.patch({
    role: 'OPS_CSKH',
    custom_role_id: state.custom.id,
    warehouse_scopes: [],
  });
  assert.equal(result.data.custom_role_id, state.custom.id);
  assert.deepEqual(result.data.warehouse_scopes, []);
});

test('PATCH checks custom permissions and the locked fallback when a grant is removed', async () => {
  const { state, calls, log } = setup((s) => {
    s.target.role = 'OPS_CSKH';
  });
  state.target.role = 'WAREHOUSE';
  state.permissions = ['iam:manage_users'];
  await assert.rejects(
    calls.patch({ custom_role_id: state.custom.id }),
    rejectsWith('PRIVILEGE_ESCALATION_DENIED')
  );
  state.target.custom_role_id = state.custom.id;
  state.permissions = [...SYSTEM_ROLES.find((r) => r.code === 'OWNER')!.permissions];
  state.assurance.authAssurance = 'PASSWORD';
  await assert.rejects(
    calls.patch({ custom_role_id: null }),
    rejectsWith('MFA_FRESH_AUTH_REQUIRED')
  );
  assert.equal(state.target.custom_role_id, state.custom.id);
  assert.ok(!log.includes('UPDATE') && !log.includes('AUDIT'));
});

test('PATCH requires live management permission and a target in the session merchant', async () => {
  for (const onLock of [
    (s: ReturnType<typeof rows>) => {
      s.permissions = ['order:view'];
    },
    (s: ReturnType<typeof rows>) => {
      s.target.merchant_id = randomUUID();
    },
  ]) {
    const { state, calls, log } = setup(onLock);
    await assert.rejects(
      calls.patch({ custom_role_id: state.custom.id }),
      rejectsWith('FORBIDDEN')
    );
    assert.ok(!log.includes('UPDATE') && !log.includes('AUDIT'));
  }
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
