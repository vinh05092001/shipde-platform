import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ClaimPoliciesService, AUTHOR_PERMISSION } from '../claim-policies/claim-policies.service';
import { UsersService } from '../users/users.service';

/**
 * TASK-AI-268 round 2. Only the audit row is filtered: the response body (and the stored
 * idempotent-replay body) keeps echoing the request's correlation id unchanged, and audit
 * metadata built outside the auditLog.create literal is filtered too.
 */
const FREE_TEXT = 'customer_nguyen_0912345678';
const UUID = '3f2b8c1e-9a4d-4e7f-8b6a-1c2d3e4f5a6b';

type AuditData = { new_value?: { correlation_id?: unknown }; reason?: unknown };

function usersFixture() {
  const merchantId = randomUUID();
  const actor = { userId: randomUUID(), merchantId, role: 'OWNER', authAssurance: 'MFA' };
  const targetId = randomUUID();
  const row = (id: string) => ({
    id,
    merchant_id: merchantId,
    role: 'OWNER',
    status: 'active',
    custom_role_id: null,
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
    carrier_account_scopes: ['*'],
  });
  const audits: AuditData[] = [];
  const stored: { response?: unknown }[] = [];
  const db = {
    user: {
      findFirst: ({ where }: { where: { id: string } }) => row(where.id),
      update: ({ where }: { where: { id: string } }) => row(where.id),
    },
    mfaFactor: { findMany: () => [{ id: randomUUID() }], updateMany: () => ({ count: 1 }) },
    mfaRecoveryCode: { deleteMany: () => ({ count: 0 }) },
    mfaChallenge: { updateMany: () => ({ count: 0 }) },
    mfaAdminResetIdempotency: {
      findUnique: () => null,
      create: ({ data }: { data: { response: unknown } }) => stored.push(data),
    },
    auditLog: { create: ({ data }: { data: AuditData }) => audits.push(data) },
    $queryRaw: (_sql: TemplateStringsArray, ...values: string[]) =>
      values[0] === merchantId ? [] : [row(values[0])],
    $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  const sessions = { revokeTargetUserSessions: async () => 2 };
  const rbac = {
    lockAndAuthorizeActor: async () => ({ actorSnapshot: { ...actor } }),
  };
  const service = new UsersService(db as never, sessions as never, rbac as never);
  return { service, actor, targetId, audits, stored };
}

for (const id of [FREE_TEXT, UUID]) {
  const auditValue = id === UUID ? UUID : null;

  test(`TASK-AI-268 AC3 PATCH /users/:id/scopes echoes ${id} and audits ${auditValue}`, async () => {
    const { service, actor, targetId, audits } = usersFixture();
    const res = await service.updateUserScopes(
      targetId,
      actor.merchantId,
      { store_scopes: ['*'] },
      actor,
      id,
      '127.0.0.1'
    );
    assert.equal(res.meta.correlation_id, id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.new_value?.correlation_id, auditValue);
  });

  test(`TASK-AI-268 AC3 POST /users/:id/mfa/reset echoes ${id} and audits ${auditValue}`, async () => {
    const { service, actor, targetId, audits, stored } = usersFixture();
    const res = await service.adminResetMfa(
      targetId,
      { reason: 'Lost phone' },
      actor,
      randomUUID(),
      '127.0.0.1',
      id
    );
    assert.equal(res.meta.correlation_id, id);
    assert.equal((stored[0]?.response as typeof res).meta.correlation_id, id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.new_value?.correlation_id, auditValue);
  });

  test(`TASK-AI-268 AC3 claim policy draft audit metadata stores ${auditValue} for ${id}`, async () => {
    const audits: AuditData[] = [];
    const db = {
      $queryRaw: async () => [],
      claimPolicyVersion: {
        findFirst: async () => null,
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          ...data,
          id: randomUUID(),
          effective_from: new Date('2026-12-01'),
          effective_to: null,
          source_reference: null,
          created_at: new Date(),
        }),
      },
      auditLog: { create: async ({ data }: { data: AuditData }) => audits.push(data) },
      $transaction: (run: (tx: unknown) => unknown) => run(db),
    };
    const rbac = {
      lockAndAuthorizeActor: async () => ({ permSet: new Set([AUTHOR_PERMISSION]) }),
    };
    const service = new ClaimPoliciesService(db as never, rbac as never);
    const actor = { userId: randomUUID(), merchantId: randomUUID() };
    const input = {
      carrier_code: 'GHN',
      claim_category: 'LOST',
      trigger_event: 'DELIVERED',
      deadline_days: 30,
      evidence_requirements: ['INVOICE'],
      source_reference: null,
      effective_from: new Date('2026-12-01'),
      effective_to: null,
    };
    await service.create(actor as never, input as never, id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.new_value?.correlation_id, auditValue);
    assert.equal(audits[0]?.reason, auditValue ? `correlation_id:${UUID}` : null);
  });
}
