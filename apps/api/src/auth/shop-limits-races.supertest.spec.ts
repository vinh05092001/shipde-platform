import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Prisma } from '@prisma/client';
import request from 'supertest';
import { startBulkSuite, type BulkSuite } from '../bulk/bulk.supertest-support.spec';

let suite: BulkSuite;
before(async () => {
  suite = await startBulkSuite();
  await suite.prisma.shopLimit.create({
    data: {
      merchant_id: suite.merchantId,
      version: 1,
      max_branches: 1,
      max_warehouses: 1,
      max_active_users: 3,
    },
  });
});
after(async () => {
  await suite?.close();
});

/** Commit the competing write only after this HTTP request is queued on its database lock. */
async function race(
  hold: (tx: Prisma.TransactionClient) => Promise<void>,
  send: () => request.Test
) {
  let response: Promise<request.Response> | undefined;
  try {
    await suite.prisma.$transaction(
      async (tx) => {
        await hold(tx);
        let finished = false;
        response = send().then((res) => {
          finished = true;
          return res;
        });
        const deadline = Date.now() + 4000;
        do {
          // Refresh the activity view if the HTTP request opened a new database connection.
          await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
          const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                         WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
          if (row.waiting) return;
          if (finished) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        } while (Date.now() < deadline);
        assert.fail('HTTP request did not queue on the competing transaction');
      },
      { timeout: 15000 }
    );
  } finally {
    if (response) await response;
  }
  assert.ok(response);
  return response;
}

function refused(res: request.Response, key: string, cap: number) {
  assert.equal(res.status, 409, res.body.error?.code);
  const { code, limit_key, current, limit } = res.body.error;
  assert.deepEqual([code, limit_key, current, limit], ['SHOP_LIMIT_REACHED', key, cap, cap]);
}

test('branch activation rechecks the locked branch after its slot is filled', async () => {
  const data = { merchant_id: suite.merchantId, name: 'Branch' };
  const target = await suite.prisma.branch.create({ data: { ...data, code: 'TARGET' } });
  const res = await race(
    async (tx) => {
      await tx.branch.update({ where: { id: target.id }, data: { status: 'INACTIVE' } });
      await tx.branch.create({ data: { ...data, code: 'REPLACEMENT' } });
    },
    () =>
      request(suite.server)
        .post(`/api/v1/branches/${target.id}/activate`)
        .set('Authorization', `Bearer ${suite.ownerToken}`)
  );
  refused(res, 'max_branches', 1);
  assert.equal(
    (await suite.prisma.branch.findUniqueOrThrow({ where: { id: target.id } })).status,
    'INACTIVE'
  );
});

test('warehouse PATCH rechecks the locked warehouse after its slot is filled', async () => {
  const data = {
    merchant_id: suite.merchantId,
    name: 'Warehouse',
    contact_name: 'Contact',
    contact_phone: '0901234567',
    address_line: 'Fixture',
    district: 'District',
    city: 'City',
    address_json: {},
  };
  const target = await suite.prisma.warehouse.create({ data: { ...data, code: 'TARGET' } });
  const res = await race(
    async (tx) => {
      await tx.warehouse.update({ where: { id: target.id }, data: { status: 'inactive' } });
      await tx.warehouse.create({ data: { ...data, code: 'REPLACEMENT' } });
    },
    () =>
      request(suite.server)
        .patch(`/api/v1/warehouses/${target.id}`)
        .set('Authorization', `Bearer ${suite.ownerToken}`)
        .send({ status: 'active' })
  );
  refused(res, 'max_warehouses', 1);
  assert.equal(
    (await suite.prisma.warehouse.findUniqueOrThrow({ where: { id: target.id } })).status,
    'inactive'
  );
});

const activate = (id: string) =>
  request(suite.server)
    .post(`/api/v1/users/${id}/activate`)
    .set('Authorization', `Bearer ${suite.ownerToken}`)
    .send({ reason: 'Resume' });

test('a waiting reactivation uses the lower cap committed by the administrator', async () => {
  const target = await suite.createUser({ status: 'suspended' });
  const res = await race(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${suite.merchantId}::uuid FOR UPDATE`;
      await tx.shopLimit.update({
        where: { merchant_id: suite.merchantId },
        data: { max_active_users: 1, version: { increment: 1 } },
      });
    },
    () => activate(target.id)
  );
  refused(res, 'max_active_users', 1);
  assert.equal(
    (await suite.prisma.user.findUniqueOrThrow({ where: { id: target.id } })).status,
    'suspended'
  );
});

test('acceptance committing during the seat count keeps the invitee visible', async () => {
  const merchant_id = suite.merchantId;
  const target = await suite.createUser({ status: 'suspended' });
  const occupied =
    1 +
    (await suite.prisma.user.count({
      where: { merchant_id, status: { equals: 'active', mode: 'insensitive' } },
    }));
  const email = `accept-${randomUUID()}@example.invalid`;
  const invite = await suite.prisma.invitation.create({
    data: {
      merchant_id,
      email,
      role: 'ACCOUNTANT',
      token_hash: randomUUID(),
      expires_at: new Date(Date.now() + 3600000),
    },
  });
  await suite.prisma.shopLimit.update({
    where: { merchant_id },
    data: { max_active_users: occupied },
  });
  const res = await race(
    async (tx) => {
      // Delay the invitation read. With two count statements the user count can already finish.
      await tx.$executeRaw`LOCK TABLE invitations IN ACCESS EXCLUSIVE MODE`;
      await tx.invitation.update({
        where: { id: invite.id },
        data: { status: 'ACCEPTED', consumed_at: new Date() },
      });
      await tx.user.create({
        data: {
          merchant_id,
          email,
          full_name: 'Invitee',
          role: invite.role,
          password_hash: 'fixture',
          status: 'ACTIVE',
        },
      });
    },
    () => activate(target.id)
  );
  refused(res, 'max_active_users', occupied);
  assert.equal(
    (await suite.prisma.user.findUniqueOrThrow({ where: { id: target.id } })).status,
    'suspended'
  );
});
