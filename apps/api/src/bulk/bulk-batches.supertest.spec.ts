import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { BulkActionResponseData } from '@shipde/contracts';
import { startBulkSuite, type BulkSuite } from './bulk.supertest-support.spec';

let suite: BulkSuite;
before(async () => {
  suite = await startBulkSuite();
});
after(() => suite?.close());

test('isolates a database failure and replays the stored partial result', async (t) => {
  const { Prisma } = (await import('@prisma/client')).default;
  const { prisma, merchantId } = suite;
  const phone = '0909000001';
  const failed = await suite.createUser({ status: 'suspended', phone });
  const healthy = await suite.createUser({ status: 'suspended' });
  const key = randomUUID();
  const ids = [failed.id, healthy.id];
  const body = { entity_type: 'users', action: 'activate', ids };
  const auditWhere = { merchant_id: merchantId, action: 'USER_ACTIVATED', entity_id: { in: ids } };

  // DDL identifiers and trigger arguments come only from generated UUIDs.
  const suffix = key.replaceAll('-', '');
  const fn = `bulk_test_guard_${suffix}`;
  const trigger = `bulk_test_trg_${suffix}`;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(
      Prisma.raw(`
      CREATE FUNCTION ${fn}() RETURNS trigger AS $fn$
      BEGIN
        IF NEW.id IN (TG_ARGV[0]::uuid, TG_ARGV[1]::uuid) AND NOT EXISTS (
          SELECT 1 FROM bulk_action_batches WHERE merchant_id = NEW.merchant_id
            AND idempotency_key = TG_ARGV[2] AND status = 'IN_PROGRESS'
        ) THEN
          RAISE EXCEPTION 'missing upfront batch reservation';
        END IF;
        IF NEW.id = TG_ARGV[0]::uuid THEN
          RAISE EXCEPTION 'private failing row email=% phone=% token=test-not-a-secret-db SQL=UPDATE users',
            NEW.email, NEW.phone USING ERRCODE = 'XX000';
        END IF;
        RETURN NEW;
      END;
      $fn$ LANGUAGE plpgsql
      `)
    );
    await tx.$executeRaw(
      Prisma.raw(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON users
        FOR EACH ROW EXECUTE FUNCTION ${fn}('${failed.id}', '${healthy.id}', '${key}')`)
    );
  });
  t.after(async () => {
    await prisma.$transaction([
      prisma.$executeRaw(Prisma.raw(`DROP TRIGGER ${trigger} ON users`)),
      prisma.$executeRaw(Prisma.raw(`DROP FUNCTION ${fn}()`)),
    ]);
  });

  const submit = () =>
    suite.post(suite.ownerToken).set('Idempotency-Key', key).send(body).expect(200);
  const res = await submit();
  const data: BulkActionResponseData = res.body.data;
  assert.equal(data.total_count, 2);
  assert.equal(data.success_count, 1);
  assert.equal(data.failure_count, 1);
  assert.equal(data.is_partial_failure, true);
  assert.deepEqual(data.succeeded_ids, [healthy.id]);
  assert.deepEqual(data.failed_ids, [failed.id]);
  const item = data.results.find((result) => result.id === failed.id);
  assert.ok(item?.error);
  assert.equal(item.error.code, 'INTERNAL_ERROR');
  assert.ok(!item.error.message.includes('private failing row'));

  const failedUser = await prisma.user.findUniqueOrThrow({
    where: { merchant_id: merchantId, id: failed.id },
  });
  const healthyUser = await prisma.user.findUniqueOrThrow({
    where: { merchant_id: merchantId, id: healthy.id },
  });
  assert.equal(failedUser.status, 'suspended');
  assert.equal(healthyUser.status, 'active');
  const logs = await prisma.auditLog.findMany({ where: auditWhere });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].entity_id, healthy.id);

  const batch = await prisma.bulkActionBatch.findUniqueOrThrow({
    where: { merchant_id_idempotency_key: { merchant_id: merchantId, idempotency_key: key } },
  });
  assert.equal(batch.status, 'PARTIAL_FAILURE');
  assert.equal(batch.success_count, 1);
  assert.equal(batch.failure_count, 1);
  assert.deepEqual(batch.results, data);
  const serialized = JSON.stringify([res.body, batch.results]);
  assert.ok(failed.email);
  const diagnostics = [
    'private failing row',
    phone,
    failed.email,
    'test-not-a-secret-db',
    'UPDATE users',
  ];
  for (const raw of diagnostics) {
    assert.ok(!serialized.includes(raw), 'response and stored results must omit raw diagnostics');
  }
  assert.deepEqual((await submit()).body.data, data);
  assert.equal(await prisma.auditLog.count({ where: auditWhere }), 1);
});

test('rejects a changed payload for a reserved key', async () => {
  const first = await suite.createUser({ status: 'suspended' });
  const second = await suite.createUser({ status: 'suspended' });
  const key = randomUUID();
  const activate = (id: string) =>
    suite
      .post(suite.ownerToken)
      .set('Idempotency-Key', key)
      .send({ entity_type: 'users', action: 'activate', ids: [id] });
  const initial = await activate(first.id).expect(200);
  assert.deepEqual(initial.body.data.succeeded_ids, [first.id]);
  const conflict = await activate(second.id).expect(409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(conflict.body.meta.correlation_id, conflict.headers['x-correlation-id']);
  const where = { merchant_id: suite.merchantId, id: second.id };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'suspended');
});

test('masks status audits and records session revocation', async () => {
  const { prisma, merchantId, ownerToken } = suite;
  const phone = '0901111111';
  const target = await suite.createUser({ role: 'OWNER', phone });
  await suite.createSession(target);
  const email = 'audit-note@example.invalid';
  const reasonPhone = '0909123456';
  const credential = 'test-not-a-secret-bulk-reason';
  const opaque = 'test-not-a-secret-opaque-reason';
  const reason = `${email} ${reasonPhone} token=${credential} ${opaque}`;
  const body = { entity_type: 'users', ids: [target.id] };
  const suspend = await suite
    .post(ownerToken)
    .send({ ...body, action: 'deactivate', confirm: true, params: { reason } })
    .expect(200);
  assert.equal(suspend.body.data.success_count, 1);
  const session = await prisma.deviceSession.findFirstOrThrow({
    where: { merchant_id: merchantId, user_id: target.id },
  });
  assert.equal(session.status, 'REVOKED');
  const activate = await suite
    .post(ownerToken)
    .send({ ...body, action: 'activate' })
    .expect(200);
  assert.deepEqual(activate.body.data.succeeded_ids, [target.id]);

  const logs = await prisma.auditLog.findMany({ where: { merchant_id: merchantId } });
  const targetLogs = logs.filter((log) => log.entity_id === target.id);
  assert.deepEqual(targetLogs.map((log) => log.action).sort(), [
    'SESSIONS_REVOKED_ALL',
    'USER_ACTIVATED',
    'USER_SUSPENDED',
  ]);
  for (const log of targetLogs.filter((log) => log.action !== 'SESSIONS_REVOKED_ALL')) {
    assert.equal(log.user_id, suite.owner.id);
  }
  assert.ok(target.email);
  const sensitive = [
    'password_hash',
    'session_token',
    phone,
    target.email,
    email,
    reasonPhone,
    credential,
    opaque,
  ];
  for (const log of logs) {
    const serialized = JSON.stringify(log);
    for (const raw of sensitive) {
      assert.ok(!serialized.includes(raw), 'audit must mask identifiers and sensitive reason text');
    }
  }
});
