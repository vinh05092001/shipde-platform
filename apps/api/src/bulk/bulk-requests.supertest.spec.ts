import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { startBulkSuite, type BulkSuite } from './bulk.supertest-support.spec';

let suite: BulkSuite;
before(async () => {
  suite = await startBulkSuite();
});
after(() => suite?.close());

function assertCorrelation(res: { body: any; headers: Record<string, string> }) {
  assert.ok(res.headers['x-correlation-id']);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
}

test('rejects unauthenticated requests', async () => {
  const res = await suite
    .post()
    .send({ entity_type: 'users', action: 'activate', ids: [randomUUID()] })
    .expect(401);
  assertCorrelation(res);
});

test('rejects an unsupported entity', async () => {
  const res = await suite
    .post(suite.ownerToken)
    .send({ entity_type: 'orders', action: 'activate', ids: [randomUUID()] })
    .expect(400);
  assert.equal(res.body.error.code, 'UNSUPPORTED_BULK_ENTITY');
  assert.ok(res.body.error.next_action);
  assertCorrelation(res);
});

test('rejects an empty ID list', async () => {
  const res = await suite
    .post(suite.ownerToken)
    .send({ entity_type: 'users', action: 'activate', ids: [] })
    .expect(400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.equal(res.body.error.fields[0].field, 'ids');
  assert.equal(res.body.error.fields[0].code, 'EMPTY_ID_LIST');
});

test('requires confirmation before suspension', async () => {
  const user = await suite.createUser();
  const res = await suite
    .post(suite.ownerToken)
    .send({ entity_type: 'users', action: 'deactivate', ids: [user.id] })
    .expect(400);
  assert.equal(res.body.error.code, 'CONFIRMATION_REQUIRED');
  const where = { merchant_id: suite.merchantId, id: user.id };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'active');
});

test('requires permission to manage users', async () => {
  const staffToken = await suite.createSession(await suite.createUser());
  const user = await suite.createUser({ status: 'suspended' });
  const res = await suite
    .post(staffToken)
    .send({ entity_type: 'users', action: 'activate', ids: [user.id] })
    .expect(403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  assertCorrelation(res);
  const where = { merchant_id: suite.merchantId, id: user.id };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'suspended');
});
