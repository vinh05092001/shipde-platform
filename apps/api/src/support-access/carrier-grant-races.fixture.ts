import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
import type request from 'supertest';
import { type CarrierProbes, GhnProbe, SHOP_PAGE_SIZE } from '../carrier-accounts/carrier-probe';
import type { CarrierVault } from '../carrier-accounts/carrier-vault';
import type { PrismaService } from '../prisma/prisma.service';
import { MFA_FRESH_WINDOW_MS } from '../rbac/rbac.service';
import { assertNoCredentialMaterial } from './carrier-grant-http.fixture';

type Tx = Prisma.TransactionClient;
const EXPIRE_IN_MS = 1800;

async function waitForBlocked(tx: Tx, count: number, finished: () => boolean) {
  const deadline = Date.now() + 3000;
  do {
    await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
    const [row] = await tx.$queryRaw<{ waiting: number }[]>`
      WITH RECURSIVE blocked(pid) AS (
        SELECT pg_backend_pid()
        UNION
        SELECT activity.pid FROM pg_stat_activity activity JOIN blocked
          ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
        WHERE activity.datname = current_database()
      )
      SELECT count(*)::int - 1 AS waiting FROM blocked`;
    if (row.waiting === count) return;
    if (finished()) break;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail(`expected ${count} HTTP requests to wait on the competing PostgreSQL lock`);
}

/** Release the competing lock only after PostgreSQL confirms the HTTP request is waiting. */
async function whileBlocked(
  db: PrismaService,
  hold: (tx: Tx) => Promise<unknown>,
  send: () => request.Test,
  beforeRelease: (tx: Tx) => Promise<unknown>
) {
  let response: Promise<request.Response> | undefined;
  try {
    await db.$transaction(async (tx) => {
      await hold(tx);
      let finished = false;
      response = send().then((res) => {
        finished = true;
        return res;
      });
      await waitForBlocked(tx, 1, () => finished);
      return beforeRelease(tx);
    });
  } finally {
    if (response) await response;
  }
  assert.ok(response);
  return response;
}

async function waitUntilExpired(tx: Tx, deadline: Date) {
  const [row] = await tx.$queryRaw<{ remaining: number }[]>`
    SELECT EXTRACT(EPOCH FROM (${deadline}::timestamptz - clock_timestamp()))::double precision AS remaining`;
  assert.ok(row.remaining > 0, 'authority should still be live when the request reaches the lock');
  await tx.$executeRaw`SELECT pg_sleep(${row.remaining + 0.04}::double precision)`;
}

export function carrierGrantRaces(
  http: ReturnType<typeof request>,
  db: PrismaService,
  vault: CarrierVault,
  probes: CarrierProbes,
  {
    shop,
    owner,
    ownerId,
    operator,
    operatorId,
  }: Record<'shop' | 'owner' | 'ownerId' | 'operator' | 'operatorId', string>
) {
  const base = `/api/v1/admin/shops/${shop}/carrier-accounts`;
  const grantPath = '/api/v1/support/access-grants';
  const revoke = () => http.post(`${grantPath}/revoke-active`).auth(owner, { type: 'bearer' });
  const grant = async () => {
    // A prior failing case may have left a grant active for this shop.
    await revoke().expect((res) => assert.ok([200, 409].includes(res.status)));
    const res = await http
      .post(grantPath)
      .auth(owner, { type: 'bearer' })
      .send({ scope: 'READ_WRITE', purpose: 'CARRIER_CONNECTION', duration_hours: 1 })
      .expect(201);
    return res.body.data.id as string;
  };
  const connect = () => {
    const token = randomUUID();
    return http
      .post(base)
      .auth(operator, { type: 'bearer' })
      .set('Idempotency-Key', randomUUID())
      .send({
        alias: randomUUID(),
        environment: 'sandbox',
        carrier_code: 'GHN',
        permission_profile: 'OBSERVE',
        external_account_ref: '12345',
        scope: { shop_id: shop, warehouse_id: null },
        credential: { token },
      })
      .expect((res) => assertNoCredentialMaterial(res, token));
  };
  const effects = async () => {
    const where = { merchant_id: shop };
    return Promise.all([
      db.carrierAccount.count({ where }),
      db.carrierCredentialVersion.count({ where }),
      db.carrierTestRequest.count({ where }),
      db.auditLog.count({ where: { ...where, action: 'carrier.connect.accepted' } }),
    ]);
  };
  const expiry = async () => {
    const [row] = await db.$queryRaw<{ deadline: Date }[]>`
      SELECT clock_timestamp() + ${EXPIRE_IN_MS} * interval '1 millisecond' AS deadline`;
    return row.deadline;
  };
  const setGrantExpiry = (id: string, expires_at: Date) =>
    db.supportAccessGrant.update({ where: { id, merchant_id: shop }, data: { expires_at } });
  const setMfa = (mfa_verified_at: Date) =>
    db.deviceSession.updateMany({ where: { user_id: operatorId }, data: { mfa_verified_at } });

  return {
    async connectExpires() {
      const id = await grant();
      const before = await effects();
      const deadline = await expiry();
      await setGrantExpiry(id, deadline);
      const response = await whileBlocked(
        db,
        (tx) => tx.$executeRaw`LOCK TABLE carrier_test_requests IN SHARE MODE`,
        connect,
        (tx) => waitUntilExpired(tx, deadline)
      );
      assert.deepEqual(
        [response.status, response.body.error?.code],
        [403, 'SUPPORT_ACCESS_REQUIRED']
      );
      assert.deepEqual(await effects(), before);
    },

    async connectAndWithdraw(first: 'connect' | 'withdrawal') {
      const id = await grant();
      const before = await effects();
      const connectFirst = first === 'connect';
      const [startFirst, startSecond] = connectFirst ? [connect, revoke] : [revoke, connect];
      let second: Promise<request.Response> | undefined;
      let firstResponse: request.Response;
      try {
        firstResponse = await whileBlocked(
          db,
          (tx) => tx.$queryRaw`SELECT id FROM merchants WHERE id = ${shop}::uuid FOR NO KEY UPDATE`,
          startFirst,
          async (tx) => {
            let finished = false;
            second = startSecond().then((res) => {
              finished = true;
              return res;
            });
            await waitForBlocked(tx, 2, () => finished);
          }
        );
      } finally {
        if (second) await second;
      }
      assert.ok(second);
      const secondResponse = await second;
      const [connected, withdrawn] = connectFirst
        ? [firstResponse, secondResponse]
        : [secondResponse, firstResponse];
      assert.equal(withdrawn.status, 200);
      assert.equal(withdrawn.body.data.id, id);
      assert.equal(withdrawn.body.data.status, 'REVOKED');
      assert.equal(withdrawn.body.data.revoked_by, ownerId);
      const where = { merchant_id: shop };
      const revocations = await db.auditLog.findMany({
        where: { ...where, action: 'support_access.revoked', entity_id: id },
      });
      assert.deepEqual(
        revocations.map((row) => row.actor),
        [ownerId]
      );
      if (!connectFirst) {
        assert.deepEqual(
          [connected.status, connected.body.error?.code],
          [403, 'SUPPORT_ACCESS_REQUIRED']
        );
        assert.deepEqual(await effects(), before);
        return;
      }
      assert.equal(connected.status, 202);
      assert.deepEqual(
        await effects(),
        before.map((count) => count + 1)
      );
      const { resource_id: account_id, command_id } = connected.body.data;
      const account = await db.carrierAccount.findFirstOrThrow({
        where: { ...where, id: account_id },
      });
      const credential = await db.carrierCredentialVersion.findFirstOrThrow({
        where: { ...where, account_id },
      });
      const job = await db.carrierTestRequest.findFirstOrThrow({
        where: { ...where, id: command_id },
      });
      const accepted = await db.auditLog.findFirstOrThrow({
        where: { ...where, entity_id: account_id, action: 'carrier.connect.accepted' },
      });
      assert.equal(account.status, 'TESTING');
      assert.equal(account.encrypted_credentials, credential.id);
      assert.equal(credential.status, 'CURRENT');
      assert.equal(credential.version, 1);
      assert.ok(credential.ciphertext);
      assert.deepEqual(
        [job.account_id, job.version, job.operation, job.status],
        [account_id, credential.version, 'CONNECT', 'PENDING']
      );
      assert.equal(accepted.actor, operatorId);
      const audit = accepted.new_value as Record<string, unknown>;
      assert.equal(audit.support_grant_id, id);
      assert.equal(audit.on_behalf_shop_id, shop);
      assert.equal(audit.command_id, command_id);
    },

    async rotationExpires(
      t: TestContext,
      authority: 'grant' | 'MFA',
      boundary: 'account lock' | 'mutation'
    ) {
      const id = await grant();
      const connected = await connect().expect(202);
      const account_id: string = connected.body.data.resource_id;
      const where = { merchant_id: shop, account_id };
      const original = await db.carrierCredentialVersion.findFirstOrThrow({ where });
      const token = randomUUID();
      const seal = t.mock.method(vault, 'seal');
      try {
        const deadline = await expiry();
        if (authority === 'grant') await setGrantExpiry(id, deadline);
        else await setMfa(new Date(deadline.getTime() - MFA_FRESH_WINDOW_MS));

        const response = await whileBlocked(
          db,
          boundary === 'account lock'
            ? (tx) => tx.$queryRaw`SELECT id FROM carrier_accounts
                WHERE merchant_id = ${shop}::uuid AND id = ${account_id}::uuid FOR UPDATE`
            : (tx) => tx.$queryRaw`SELECT id FROM carrier_credential_versions
                WHERE merchant_id = ${shop}::uuid AND id = ${original.id}::uuid FOR UPDATE`,
          () =>
            http
              .post(`${base}/${account_id}/credential/rotate`)
              .auth(operator, { type: 'bearer' })
              .set('Idempotency-Key', randomUUID())
              .send({ credential: { token } })
              .expect((res) => assertNoCredentialMaterial(res, token, original.ciphertext)),
          (tx) => waitUntilExpired(tx, deadline)
        );
        const code = authority === 'grant' ? 'SUPPORT_ACCESS_REQUIRED' : 'MFA_FRESH_AUTH_REQUIRED';
        assert.deepEqual([response.status, response.body.error?.code], [403, code]);
        assert.equal(seal.mock.callCount(), boundary === 'account lock' ? 0 : 1);
        assert.equal(await db.carrierCredentialVersion.count({ where }), 1);
        const current = await db.carrierCredentialVersion.findFirstOrThrow({ where });
        assert.equal(current.status, 'CURRENT');
        assert.ok(current.ciphertext === original.ciphertext, 'current ciphertext was changed');
        const account = await db.carrierAccount.findUniqueOrThrow({
          where: { merchant_id_id: { merchant_id: shop, id: account_id } },
        });
        assert.equal(account.encrypted_credentials, original.id);
        assert.equal(
          await db.auditLog.count({
            where: {
              merchant_id: shop,
              entity_id: account_id,
              action: 'carrier.credential.rotated',
            },
          }),
          0
        );
      } finally {
        await setMfa(new Date());
        await revoke();
      }
    },

    async probeWithdrawnBeforeDispatch(t: TestContext) {
      await grant();
      const connected = await connect().expect(202);
      const account_id: string = connected.body.data.resource_id;
      const version = await db.carrierCredentialVersion.findFirstOrThrow({
        where: { merchant_id: shop, account_id },
      });
      const openCredential = vault.open.bind(vault);
      const transaction = db.$transaction.bind(db);
      const dispatched = t.mock.fn(async () => Response.json({}));
      const ghn = new GhnProbe({ sandbox: 'https://ghn.test' }, dispatched);
      t.mock.method(probes, 'probe', ghn.probe.bind(ghn));
      const authorization = t.mock.method(db, '$transaction');
      let opened = '';
      const open = t.mock.method(vault, 'open', (...args: Parameters<CarrierVault['open']>) => {
        opened = openCredential(...args);
        // Let the real owner route commit its withdrawal before the next authorization snapshot.
        authorization.mock.mockImplementationOnce(async (...args: [unknown, unknown?]) => {
          await revoke().expect(200);
          return Reflect.apply(transaction, db, args);
        });
        return opened;
      });
      try {
        const response = await http
          .get(`${base}/${account_id}/test`)
          .auth(operator, { type: 'bearer' })
          .expect((res) => assertNoCredentialMaterial(res, version.ciphertext, opened));
        assert.deepEqual(
          [response.status, response.body.error?.code],
          [403, 'SUPPORT_ACCESS_REQUIRED']
        );
        assert.equal(open.mock.callCount(), 1);
        assert.equal(dispatched.mock.callCount(), 0);
      } finally {
        await revoke();
      }
    },

    async probeWithdrawnWhileDispatched(t: TestContext, hasFollowUp: boolean) {
      await grant();
      const connected = await connect().expect(202);
      const account_id: string = connected.body.data.resource_id;
      let revoked = false;
      let credential = '';
      const shops = hasFollowUp
        ? Array.from({ length: SHOP_PAGE_SIZE }, (_, index) => ({ _id: String(index + 1) }))
        : [{ _id: '12345' }];
      const dispatched = t.mock.fn(async (_url: string, init: RequestInit) => {
        credential = new Headers(init.headers).get('Token') ?? '';
        if (!revoked) {
          const res = await revoke().timeout({ deadline: 3000 });
          revoked = res.status === 200 && !init.signal?.aborted;
        }
        return Response.json({ code: 200, data: { shops } });
      });
      const ghn = new GhnProbe({ sandbox: 'https://ghn.test' }, dispatched, 'GET');
      t.mock.method(probes, 'probe', ghn.probe.bind(ghn));
      try {
        const response = await http
          .get(`${base}/${account_id}/test`)
          .auth(operator, { type: 'bearer' });
        assertNoCredentialMaterial(response, credential);
        assert.ok(
          credential && revoked,
          'owner must be able to commit withdrawal during the carrier call'
        );
        assert.equal(dispatched.mock.callCount(), 1);
        assert.deepEqual(
          [response.status, response.body.error?.code],
          [403, 'SUPPORT_ACCESS_REQUIRED']
        );
        assert.equal(response.body.data, undefined);
      } finally {
        await revoke();
      }
    },
  };
}
