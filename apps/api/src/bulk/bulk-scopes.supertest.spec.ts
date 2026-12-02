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
      name: 'Bulk scope admin',
      permissions: { create: [{ permission: { connect: { code: 'iam:manage_users' } } }] },
    },
  });
  const user = await suite.createUser({
    store_scopes: ['branch-north'],
    warehouse_scopes: ['wh-north'],
  });
  await suite.prisma.user.update({
    where: { merchant_id: suite.merchantId, id: user.id },
    data: { custom_role_id: role.id },
  });
  admin = { id: user.id, token: await suite.createSession(user) };
});
after(() => suite?.close());

async function assign(
  ids: string[],
  params: Record<string, unknown>,
  token: string
): Promise<BulkActionResponseData> {
  const res = await suite
    .post(token)
    .send({ entity_type: 'users', action: 'assign_scopes', ids, params })
    .expect(200);
  return res.body.data;
}

const scoped = { store_scopes: ['branch-north'], warehouse_scopes: ['wh-north'] };
const read = (merchant_id: string, id: string) =>
  suite.prisma.user.findUniqueOrThrow({ where: { merchant_id, id } });
const auditCount = (entity_id: string) =>
  suite.prisma.auditLog.count({
    where: { merchant_id: suite.merchantId, entity_id, action: 'USER_SCOPE_UPDATED' },
  });

test('AC-COM-03-11 a delegated admin assigns held scopes and is denied unheld ones', async () => {
  const target = await suite.createUser({ ...scoped, store_scopes: ['branch-north', 'x'] });
  const ok = await assign([target.id], { store_scopes: ['branch-north'] }, admin.token);
  assert.deepEqual(ok.succeeded_ids, [target.id]);
  assert.deepEqual((await read(suite.merchantId, target.id)).store_scopes, ['branch-north']);
  assert.equal(await auditCount(target.id), 1);

  for (const params of [{ store_scopes: ['branch-south'] }, { warehouse_scopes: ['*'] }]) {
    const denied = await assign([target.id], params, admin.token);
    assert.equal(denied.results[0].error?.code, 'PRIVILEGE_ESCALATION_DENIED');
  }
  const stored = await read(suite.merchantId, target.id);
  assert.deepEqual(
    [stored.store_scopes, stored.warehouse_scopes],
    [['branch-north'], ['wh-north']]
  );
  assert.equal(await auditCount(target.id), 1);
});

test('AC-COM-03-11 only an owner changes an owner, partial results are truthful', async () => {
  const coOwner = await suite.createUser({ role: 'OWNER', ...scoped });
  const staff = await suite.createUser(scoped);
  const data = await assign(
    [coOwner.id, staff.id],
    { warehouse_scopes: ['wh-north'] },
    admin.token
  );
  assert.equal(data.is_partial_failure, true);
  assert.deepEqual(data.failed_ids, [coOwner.id]);
  assert.equal(data.results[0].error?.code, 'FORBIDDEN');
  assert.equal((data.results[1].data as { note?: string }).note, 'UNCHANGED');

  const byOwner = await assign([coOwner.id], { store_scopes: ['*'] }, suite.ownerToken);
  assert.deepEqual(byOwner.succeeded_ids, [coOwner.id]);
  assert.deepEqual((await read(suite.merchantId, coOwner.id)).store_scopes, ['*']);
});

test('AC-COM-03-03 a foreign user is not found and unchanged', async () => {
  const foreign = await suite.createUser({ tenant: suite.otherMerchantId, ...scoped });
  const data = await assign(
    [foreign.id, randomUUID()],
    { store_scopes: ['branch-north'] },
    suite.ownerToken
  );
  assert.deepEqual(
    data.results.map((item) => item.error?.code),
    ['ITEM_NOT_FOUND', 'ITEM_NOT_FOUND']
  );
  assert.deepEqual(data.results[0].error, data.results[1].error);
  const stored = await read(suite.otherMerchantId, foreign.id);
  assert.deepEqual(stored.store_scopes, ['branch-north']);
  assert.equal(await suite.prisma.auditLog.count({ where: { entity_id: foreign.id } }), 0);
});

test('AC-COM-03-11 rejects an empty scope list before any change', async () => {
  const target = await suite.createUser(scoped);
  const res = await suite
    .post(suite.ownerToken)
    .send({
      entity_type: 'users',
      action: 'assign_scopes',
      ids: [target.id],
      params: { store_scopes: [] },
    })
    .expect(400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.deepEqual((await read(suite.merchantId, target.id)).store_scopes, ['branch-north']);
});
