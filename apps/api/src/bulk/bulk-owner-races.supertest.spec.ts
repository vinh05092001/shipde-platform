import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PrismaClient, type Prisma, type User } from '@prisma/client';
import request from 'supertest';
import { startBulkSuite, type BulkSuite } from './bulk.supertest-support.spec';

/**
 * Two-connection races (BR-USR-01, FEAT-COM-03 AC-04). A second Prisma client holds a lock in
 * an open transaction while HTTP requests queue behind it; the suite's client observes waits.
 */
let suite: BulkSuite;
let holder: PrismaClient;
before(async () => {
  suite = await startBulkSuite();
  holder = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
});
after(async () => {
  await holder?.$disconnect();
  await suite?.close();
});

type Tx = Prisma.TransactionClient;
type Res = { status: number; body: any };

/** Runs `lock` in an open transaction on the second connection until `release` is called. */
async function hold(lock: (tx: Tx) => Promise<unknown>) {
  let release!: () => void;
  let ready!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const locked = new Promise<void>((resolve) => (ready = resolve));
  const done = holder.$transaction(
    async (tx) => {
      await lock(tx);
      ready();
      await gate;
    },
    { timeout: 30_000, maxWait: 10_000 }
  );
  await locked;
  return async () => {
    release();
    await done;
  };
}

/**
 * Starts a request and resolves once it has finished or is waiting on a row lock. The response
 * is wrapped so awaiting start() does not also await the queued request.
 */
async function start(send: () => request.Test, waiters: number) {
  let settled = false;
  const response = new Promise<Res>((resolve, reject) =>
    send().end((err, res) => (err ? reject(err) : resolve(res)))
  ).finally(() => (settled = true));
  let seen = 0;
  for (let i = 0; i < 100 && !settled; i++) {
    const [row] = await suite.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    seen = Number(row.n);
    if (seen >= waiters) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The proof needs the request to be waiting on the lock, not answered early by a guard.
  if (settled || seen < waiters) {
    const early = settled ? JSON.stringify(await response) : 'still running';
    throw new Error(`request did not queue: ${seen}/${waiters} lock waiters; response ${early}`);
  }
  return { response };
}

const reason = { reason: 'Race regression' };
const bulkSuspend = (token: string, id: string) =>
  suite.post(token).send({
    entity_type: 'users',
    action: 'deactivate',
    ids: [id],
    confirm: true,
    params: reason,
  });
const single = {
  demotion: (token: string, id: string) =>
    request(suite.server)
      .patch(`/api/v1/users/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ role: 'OPS_CSKH' }),
  deactivation: (token: string, id: string) =>
    request(suite.server)
      .post(`/api/v1/users/${id}/deactivate`)
      .set('Authorization', `Bearer ${token}`)
      .send(reason),
  suspension: (token: string, id: string) =>
    request(suite.server)
      .post(`/api/v1/users/${id}/suspend`)
      .set('Authorization', `Bearer ${token}`)
      .send(reason),
};

/** Leaves exactly two active owners in the shop, so removing both would break BR-USR-01. */
async function owners() {
  await suite.prisma.user.updateMany({
    where: { merchant_id: suite.merchantId, role: 'OWNER' },
    data: { status: 'disabled' },
  });
  const first = await suite.createUser({ role: 'OWNER' });
  const second = await suite.createUser({ role: 'OWNER' });
  return {
    first: { user: first, token: await suite.createSession(first) },
    second: { user: second, token: await suite.createSession(second) },
  };
}

const activeOwners = () =>
  suite.prisma.user.count({
    where: { merchant_id: suite.merchantId, role: 'OWNER', status: 'active' },
  });

for (const [name, send] of Object.entries(single)) {
  test(`BR-USR-01 keeps an active owner when bulk suspension races single ${name}`, async () => {
    const { first, second } = await owners();
    // Pause the bulk request after its owner count and status write, inside its transaction.
    const release = await hold(
      (tx) =>
        tx.$queryRaw`SELECT id FROM device_sessions WHERE user_id = ${second.user.id}::uuid FOR UPDATE`
    );
    let bulk: { response: Promise<Res> } | undefined;
    let other: { response: Promise<Res> } | undefined;
    try {
      bulk = await start(() => bulkSuspend(first.token, second.user.id), 1);
      other = await start(() => send(second.token, first.user.id), 2);
    } finally {
      await release();
    }
    const [bulkRes, otherRes] = await Promise.all([bulk!.response, other!.response]);
    assert.equal(bulkRes.status, 200);
    assert.notEqual(otherRes.status, 200, `single ${name} must not remove the last owner`);
    assert.equal(await activeOwners(), 1);
  });
}

async function queuedCaller(send: (token: string, id: string) => request.Test) {
  const caller = await suite.createUser({ role: 'OWNER' });
  const token = await suite.createSession(caller);
  const target = await suite.createUser();
  await suite.createSession(target);
  const startedAt = new Date();
  // The caller is suspended by a transaction that holds the merchant lock while the request waits.
  const release = await hold(async (tx) => {
    await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${suite.merchantId}::uuid FOR NO KEY UPDATE`;
    await tx.user.update({ where: { id: caller.id }, data: { status: 'suspended' } });
  });
  let pending: { response: Promise<Res> } | undefined;
  try {
    pending = await start(() => send(token, target.id), 1);
  } finally {
    await release();
  }
  const res = await pending!.response;
  assert.ok([401, 403].includes(res.status), `expected 401 or 403, got ${res.status}`);
  return { target, startedAt };
}

async function assertUntouched(target: User, since: Date) {
  const where = { merchant_id: suite.merchantId, id: target.id };
  assert.equal((await suite.prisma.user.findUniqueOrThrow({ where })).status, 'active');
  const sessions = await suite.prisma.deviceSession.findMany({ where: { user_id: target.id } });
  assert.ok(sessions.length > 0 && sessions.every((s) => s.status === 'ACTIVE'));
  const audits = await suite.prisma.auditLog.count({
    where: { merchant_id: suite.merchantId, created_at: { gte: since } },
  });
  assert.equal(audits, 0);
}

test('AC-COM-03-04 rejects a queued bulk request whose caller lost authority', async () => {
  const { target, startedAt } = await queuedCaller(bulkSuspend);
  await assertUntouched(target, startedAt);
});

test('BR-USR-01 rejects a queued single suspension whose caller lost authority', async () => {
  const { target, startedAt } = await queuedCaller(single.suspension);
  await assertUntouched(target, startedAt);
});
