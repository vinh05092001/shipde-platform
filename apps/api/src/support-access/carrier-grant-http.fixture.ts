import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import type { ConnectQueueConsumer } from '../carrier-accounts/connect-consumer';
import type { PrismaService } from '../prisma/prisma.service';

const publicKeys = {
  connect: ['command_id', 'resource_id', 'status'],
  check: ['status', 'error_code'],
  result: ['command_id', 'resource_id', 'status', 'result'],
  rotate: ['id', 'status', 'credential_version'],
  list: [
    'id',
    'carrier_code',
    'alias',
    'environment',
    'permission_profile',
    'scope',
    'status',
    'health',
    'credential_expires_at',
    'created_at',
  ],
};

function assertKeys(value: object, keys: string[]) {
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort());
}

function assertPublicShape(res: request.Response, endpoint: keyof typeof publicKeys) {
  const { data, meta, error } = res.body;
  if (res.status >= 400) {
    assertKeys(res.body, ['error', 'meta']);
    assertKeys(error, ['code', 'message', 'retryable']);
    assertKeys(meta, ['correlation_id']);
    return;
  }
  assertKeys(res.body, ['data', 'meta']);
  if (endpoint === 'list') {
    assertKeys(meta, [
      'correlation_id',
      'page',
      'page_size',
      'shop_name',
      'grant_expires_at',
      'can_write',
    ]);
    assert.ok(Array.isArray(data));
    for (const row of data) {
      assertKeys(row, publicKeys.list);
      assertKeys(row.scope, ['shop_id', 'warehouse_id']);
    }
    return;
  }
  assertKeys(meta, ['correlation_id']);
  assertKeys(data, publicKeys[endpoint]);
  if (endpoint === 'result' && data.result !== null)
    assertKeys(data.result, [
      'account_status',
      'checked_at',
      'latency_ms',
      'error_code',
      'capabilities',
    ]);
}

export function assertNoCredentialMaterial(res: request.Response, ...values: string[]) {
  const response = `${res.text}\n${JSON.stringify(res.headers)}`;
  assert.ok(
    !/"(?:credential|token|ciphertext|encrypted_credentials|fingerprint|key_hash)"\s*:/i.test(
      response
    ),
    'support response contains a private credential field'
  );
  for (const value of values) {
    if (value)
      assert.ok(!response.includes(value), 'support response contains credential material');
  }
}

export async function exerciseCarrierGrant(
  http: ReturnType<typeof request>,
  db: PrismaService,
  consumer: ConnectQueueConsumer,
  {
    shop,
    other,
    owner,
    otherOwner,
    operator,
    operatorId,
  }: Record<'shop' | 'other' | 'owner' | 'otherOwner' | 'operator' | 'operatorId', string>
) {
  const base = (id = shop) => `/api/v1/admin/shops/${id}/carrier-accounts`;
  const grantPath = '/api/v1/support/access-grants';
  const auth = (token = operator) => ({ Authorization: 'Bearer ' + token });
  const grant = (scope: string, purpose = 'CARRIER_CONNECTION') =>
    http.post(grantPath).set(auth(owner)).send({ scope, purpose, duration_hours: 1 }).expect(201);
  const revoke = () =>
    http
      .post(grantPath + '/revoke-active')
      .set(auth(owner))
      .expect(200);
  const body = {
    alias: 'Fixture',
    environment: 'sandbox',
    carrier_code: 'GHN',
    permission_profile: 'OBSERVE',
    external_account_ref: '12345',
    scope: { shop_id: shop, warehouse_id: null },
    credential: { token: randomUUID() },
  };
  const key = randomUUID(),
    rotateKey = randomUUID(),
    replacement = randomUUID();
  const responses: request.Response[] = [];
  const support = (endpoint: keyof typeof publicKeys, call: request.Test, token = operator) =>
    call.set(auth(token)).expect((res) => {
      assertPublicShape(res, endpoint);
      assertNoCredentialMaterial(res, body.credential.token, replacement);
      responses.push(res);
    });
  let account: string = randomUUID();
  let command: string = randomUUID();
  const list = (id = shop) => support('list', http.get(base(id)));
  const connect = (id = shop) =>
    support('connect', http.post(base(id)).set('Idempotency-Key', key).send(body));
  const check = (id = shop, acc = account) => support('check', http.get(`${base(id)}/${acc}/test`));
  const result = (id = shop, acc = account, cmd = command, token = operator) =>
    support('result', http.get(`${base(id)}/${acc}/connect-result/${cmd}`), token);
  const rotate = (id = shop, acc = account) =>
    support(
      'rotate',
      http
        .post(`${base(id)}/${acc}/credential/rotate`)
        .set('Idempotency-Key', rotateKey)
        .send({ credential: { token: replacement } })
    );
  const denied = async (id = shop) => {
    for (const call of [list, connect, check, rotate]) await call(id).expect(403);
    assert.equal((await result(id).expect(403)).body.error.code, 'SUPPORT_ACCESS_REQUIRED');
  };
  await http.post(grantPath + '/revoke-active').set(auth(owner));
  await denied();
  await grant('READ_WRITE', 'SUPPORT_REQUEST');
  await denied();
  await revoke();
  const writable = await grant('READ_WRITE');
  await denied(other);
  await support('list', http.get(base()), owner).expect(403);
  await result(shop, account, command, owner).expect(403);
  const writableMeta = (await list().expect(200)).body.meta;
  assert.equal(writableMeta.can_write, true);
  assert.equal(writableMeta.shop_name, 'Support grant shop');
  assert.equal(writableMeta.grant_expires_at, writable.body.data.expires_at);
  const profileName = 'Tên nhân viên tự chỉnh sửa';
  await http.patch('/api/v1/me').set(auth()).send({ full_name: profileName }).expect(200);
  const profile = await db.user.findUniqueOrThrow({ where: { id: operatorId } });
  assert.equal(profile.full_name, profileName);
  const connected = (await connect().expect(202)).body.data;
  account = connected.resource_id;
  command = connected.command_id;
  assert.deepEqual((await connect().expect(202)).body.data, connected);
  assert.equal((await result().expect(200)).body.data.result, null);
  const original = await db.carrierCredentialVersion.findFirstOrThrow({
    where: { merchant_id: shop, account_id: account, version: 1 },
  });
  assert.equal((await consumer.run({ merchantId: shop, accountId: account })).recorded, 1);
  const completed = (await result().expect(200)).body.data;
  assert.equal(completed.status, 'SUCCEEDED');
  assert.equal(completed.result.account_status, 'ACTIVE');
  const rows = (await list().expect(200)).body.data;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].connected_by_support, undefined);
  const mine = (await http.get('/api/v1/carrier-accounts').set(auth(owner)).expect(200)).body
    .data[0];
  const staffLabel = `Nhân viên hỗ trợ ShipDe · ${operatorId.slice(-8)}`;
  assert.equal(mine.connected_by_support.staff_name, staffLabel);
  assert.ok(Date.parse(mine.connected_by_support.connected_at));
  assert.deepEqual(
    (await http.get('/api/v1/carrier-accounts').set(auth(otherOwner)).expect(200)).body.data,
    []
  );
  const foreign = await http
    .post('/api/v1/carrier-accounts')
    .set(auth(otherOwner))
    .set('Idempotency-Key', randomUUID())
    .send({ ...body, scope: { shop_id: other, warehouse_id: null } })
    .expect(202);
  await check(shop, foreign.body.data.resource_id).expect(403);
  await rotate(shop, foreign.body.data.resource_id).expect(403);
  await result(shop, foreign.body.data.resource_id, foreign.body.data.command_id).expect(403);
  await result(shop, account, foreign.body.data.command_id).expect(404);
  await support(
    'connect',
    http
      .post(base())
      .set('Idempotency-Key', randomUUID())
      .send({ ...body, scope: { shop_id: other, warehouse_id: null } })
  ).expect(403);
  await support(
    'connect',
    http
      .post(base())
      .set('Idempotency-Key', randomUUID())
      .send({ ...body, permission_profile: 'ACTION' })
  ).expect(403);
  await db.deviceSession.updateMany({
    where: { user_id: operatorId },
    data: { mfa_verified_at: new Date(Date.now() - 3600000) },
  });
  assert.equal((await rotate().expect(403)).body.error.code, 'MFA_FRESH_AUTH_REQUIRED');
  await db.deviceSession.updateMany({
    where: { user_id: operatorId },
    data: { mfa_verified_at: new Date() },
  });
  const nonUuid = 'audit-reject-' + randomUUID();
  const rotated = (await rotate().set('X-Correlation-ID', nonUuid).expect(200)).body.data;
  assert.equal(rotated.credential_version, 2);
  assert.deepEqual((await rotate().expect(200)).body.data, rotated);
  const retired = await db.carrierCredentialVersion.findFirstOrThrow({
    where: { merchant_id: shop, account_id: account, version: 1 },
  });
  assert.equal(retired.ciphertext, '');
  const actions = await db.auditLog.findMany({
    where: {
      merchant_id: shop,
      entity_id: account,
      action: { in: ['carrier.connect.accepted', 'carrier.credential.rotated'] },
    },
  });
  assert.equal(actions.length, 2);
  const accepted = actions.find((row) => row.action === 'carrier.connect.accepted');
  assert.equal((accepted?.new_value as Record<string, unknown>).support_staff_name, staffLabel);
  assert.equal(actions.find((row) => row.action === 'carrier.credential.rotated')?.reason, null);
  assert.ok(!JSON.stringify(actions).includes(nonUuid));
  for (const row of actions) {
    assert.equal(row.actor, operatorId);
    assert.equal((row.new_value as Record<string, unknown>).on_behalf_shop_id, shop);
    assert.equal(
      (row.new_value as Record<string, unknown>).support_grant_id,
      writable.body.data.id
    );
  }
  assert.ok(!JSON.stringify(actions).includes(replacement));
  await revoke();
  await denied();
  const readonly = await grant('READ_ONLY');
  const readonlyMeta = (await list().expect(200)).body.meta;
  assert.equal(readonlyMeta.can_write, false);
  assert.equal(readonlyMeta.grant_expires_at, readonly.body.data.expires_at);
  await check(shop, randomUUID()).expect(403);
  const evidence = () => db.carrierCapabilityEvidence.count({ where: { merchant_id: shop } });
  const before = await evidence();
  assert.equal((await check().expect(200)).body.data.status, 'SUCCEEDED');
  await result().expect(200);
  assert.equal(await evidence(), before);
  await connect().expect(403);
  await rotate().expect(403);
  assert.equal((await list()).body.data[0].status, 'TESTING');
  await db.supportAccessGrant.update({
    where: { id: readonly.body.data.id },
    data: {
      granted_at: new Date(Date.now() - 7200000),
      expires_at: new Date(Date.now() - 3600000),
    },
  });
  await denied();
  const current = await db.carrierCredentialVersion.findFirstOrThrow({
    where: { merchant_id: shop, account_id: account, version: 2 },
  });
  // These version IDs are also the account's vault references before and after rotation.
  for (const response of responses) {
    assertNoCredentialMaterial(
      response,
      original.id,
      current.id,
      original.ciphertext,
      current.ciphertext,
      current.fingerprint ?? ''
    );
  }
}
