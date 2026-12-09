import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { BulkActionResponseData } from '@shipde/contracts';
import { startBulkSuite, type BulkSuite } from './bulk.supertest-support.spec';

let suite: BulkSuite;
let admin: { id: string; token: string };
before(async () => {
  suite = await startBulkSuite();
  const role = await suite.prisma.role.create({
    data: {
      merchant_id: suite.merchantId,
      name: 'Bulk delegated admin',
      permissions: { create: [{ permission: { connect: { code: 'iam:manage_users' } } }] },
    },
  });
  const user = await suite.createUser();
  await suite.prisma.user.update({
    where: { merchant_id: suite.merchantId, id: user.id },
    data: { custom_role_id: role.id },
  });
  admin = { id: user.id, token: await suite.createSession(user) };
});
after(() => suite?.close());

async function activate(ids: string[], token = suite.ownerToken): Promise<BulkActionResponseData> {
  const res = await suite
    .post(token)
    .send({ entity_type: 'users', action: 'activate', ids })
    .expect(200);
  return res.body.data;
}

test('activates suspended users', async () => {
  const user = await suite.createUser({ status: 'suspended' });
  const result = await activate([user.id]);
  assert.equal(result.total_count, 1);
  assert.equal(result.success_count, 1);
  assert.equal(result.failure_count, 0);
  assert.equal(result.is_partial_failure, false);
  assert.deepEqual(result.failed_ids, []);
  assert.deepEqual(result.succeeded_ids, [user.id]);
  assert.equal(result.results[0].status, 'SUCCEEDED');
  const where = { merchant_id: suite.merchantId, id: user.id };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'active');
});

test('partitions an active user and a missing ID', async () => {
  const user = await suite.createUser();
  const missing = randomUUID();
  const result = await activate([user.id, missing]);
  assert.equal(result.total_count, 2);
  assert.equal(result.success_count, 1);
  assert.equal(result.failure_count, 1);
  assert.equal(result.is_partial_failure, true);
  assert.deepEqual(result.succeeded_ids, [user.id]);
  assert.deepEqual(result.failed_ids, [missing]);
  const failed = result.results.find((item) => item.id === missing);
  assert.equal(failed?.status, 'FAILED');
  assert.equal(failed?.error?.code, 'ITEM_NOT_FOUND');
});

test('hides users in another tenant', async () => {
  const user = await suite.createUser({ tenant: suite.otherMerchantId, status: 'suspended' });
  const result = await activate([user.id]);
  assert.equal(result.failure_count, 1);
  assert.equal(result.results[0].status, 'FAILED');
  assert.equal(result.results[0].error?.code, 'ITEM_NOT_FOUND');
  assert.equal(result.results[0].data, undefined);
  const where = { merchant_id: suite.otherMerchantId, id: user.id };
  const stored = await suite.prisma.user.findUniqueOrThrow({ where });
  assert.equal(stored.merchant_id, suite.otherMerchantId);
  assert.equal(stored.status, 'suspended');
});

const suspendBody = {
  entity_type: 'users',
  action: 'deactivate',
  confirm: true,
  params: { reason: 'Rotation' },
};

test('prevents self-suspension', async () => {
  const res = await suite
    .post(suite.ownerToken)
    .send({ ...suspendBody, ids: [suite.owner.id] })
    .expect(200);
  assert.equal(res.body.data.failure_count, 1);
  assert.equal(res.body.data.results[0].error.code, 'SELF_SUSPENSION_PROHIBITED');
});

test('prevents a delegated admin from suspending the sole owner', async () => {
  const res = await suite
    .post(admin.token)
    .send({ ...suspendBody, ids: [suite.owner.id] })
    .expect(200);
  assert.equal(res.body.data.failure_count, 1);
  assert.equal(res.body.data.results[0].error.code, 'FORBIDDEN');
  const where = { id: suite.owner.id, merchant_id: suite.merchantId };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'active');
});

async function assertScopeDenied(targetId: string, token: string) {
  const result = await activate([targetId], token);
  assert.equal(result.success_count, 0);
  assert.deepEqual(result.failed_ids, [targetId]);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.equal(result.results[0].data, undefined);
  const where = { merchant_id: suite.merchantId, id: targetId };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'suspended');
  const audits = await suite.prisma.auditLog.count({
    where: { merchant_id: suite.merchantId, entity_id: targetId },
  });
  assert.equal(audits, 0);
}

async function setScopes(id: string, data: { store_scopes: string[]; warehouse_scopes: string[] }) {
  await suite.prisma.user.update({ where: { merchant_id: suite.merchantId, id }, data });
}

test('a scoped admin is denied targets with empty scopes', async () => {
  await setScopes(admin.id, { store_scopes: ['branch-south'], warehouse_scopes: ['wh-south'] });
  try {
    for (const scopes of [
      { store_scopes: [], warehouse_scopes: ['wh-south'] },
      { store_scopes: ['branch-south'], warehouse_scopes: [] },
      { store_scopes: [], warehouse_scopes: [] },
    ]) {
      const user = await suite.createUser({ status: 'suspended', ...scopes });
      await assertScopeDenied(user.id, admin.token);
    }
  } finally {
    await setScopes(admin.id, { store_scopes: ['*'], warehouse_scopes: ['*'] });
  }
});

test('the owner and a wildcard admin reach users with empty scopes', async () => {
  // Real owners often hold no scope lists: the system Owner is unscoped.
  await setScopes(suite.owner.id, { store_scopes: [], warehouse_scopes: [] });
  try {
    for (const token of [suite.ownerToken, admin.token]) {
      const user = await suite.createUser({
        status: 'suspended',
        store_scopes: [],
        warehouse_scopes: [],
      });
      const result = await activate([user.id], token);
      assert.deepEqual(result.succeeded_ids, [user.id]);
      const where = { merchant_id: suite.merchantId, id: user.id };
      assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'active');
    }
  } finally {
    await setScopes(suite.owner.id, { store_scopes: ['*'], warehouse_scopes: ['*'] });
  }
});

test('denies non-owner actors with empty scopes', async () => {
  const target = await suite.createUser({
    status: 'suspended',
    store_scopes: ['branch-south'],
    warehouse_scopes: ['wh-south'],
  });
  try {
    for (const scopes of [
      { store_scopes: [], warehouse_scopes: ['*'] },
      { store_scopes: ['*'], warehouse_scopes: [] },
      { store_scopes: [], warehouse_scopes: [] },
    ]) {
      await setScopes(admin.id, scopes);
      await assertScopeDenied(target.id, admin.token);
    }
  } finally {
    await setScopes(admin.id, { store_scopes: ['*'], warehouse_scopes: ['*'] });
  }
});
