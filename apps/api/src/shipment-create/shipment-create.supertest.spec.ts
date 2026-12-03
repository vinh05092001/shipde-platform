import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import request from 'supertest';
import { carrier, createHarness, route } from './shipment-create-fixture.test';

test('FEAT-SHP-02 create shipment command over HTTP + PostgreSQL', async (t) => {
  const { db, app, key, account, sourceOrder, shop, member, freshDraft, A, ownerA, ghn } =
    await createHarness(t);

  await t.test(
    'AC-SHP-02-01: a create books the draft version once and returns the waybill',
    async () => {
      const draft = await freshDraft();
      carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: 'GHNTEST001' });
      const k = key();
      const body = { version: 1, carrier_account_id: ghn };
      const first = await ownerA.create(draft, body, k).expect(200);
      assert.equal(first.headers['cache-control'], 'private, no-store');
      assert.deepEqual(first.body.data, {
        ...first.body.data,
        draft_id: draft,
        draft_version: 1,
        status: 'CREATED',
        attempt: 1,
        waybill_code: 'GHNTEST001',
        failure_code: null,
        next_action: null,
      });
      const before = carrier.calls.create;
      const again = await ownerA.create(draft, body, k).expect(200);
      assert.deepEqual(again.body.data, first.body.data);
      assert.equal(carrier.calls.create, before);
      assert.equal((await ownerA.read(draft).expect(200)).body.data.status, 'CREATED');
      const edit = await ownerA.edit(draft, { version: 1, cod_vnd: 1 }).expect(409);
      assert.equal(edit.body.error.code, 'SHIPMENT_NOT_EDITABLE');
    }
  );

  await t.test('AC-SHP-02-02: keys, versions and one command per draft', async () => {
    const draft = await freshDraft();
    await ownerA.edit(draft, { version: 1, cod_vnd: 1000 }).expect(200);
    const stale = await ownerA
      .create(draft, { version: 1, carrier_account_id: ghn }, key())
      .expect(409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal(stale.body.error.current_version, 2);
    await ownerA.create(draft, { version: 2, carrier_account_id: ghn }).expect(400);
    carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: 'GHNTEST002' });
    const k = key();
    await ownerA.create(draft, { version: 2, carrier_account_id: ghn }, k).expect(200);
    const changed = await ownerA
      .create(draft, { version: 1, carrier_account_id: ghn }, k)
      .expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    const second = await ownerA
      .create(draft, { version: 2, carrier_account_id: ghn }, key())
      .expect(409);
    assert.equal(second.body.error.code, 'SHIPMENT_CREATE_EXISTS');
    assert.equal(await db.shipmentCreateCommand.count({ where: { draft_id: draft } }), 1);
  });

  await t.test(
    'AC-SHP-02-04: an explicit rejection fails the draft and frees the order',
    async () => {
      const order = await sourceOrder(A.merchantId, A.w1);
      const draft = (await ownerA.draft(order)).body.data.id;
      carrier.creates.push({ kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' });
      const failed = await ownerA
        .create(draft, { version: 1, carrier_account_id: ghn }, key())
        .expect(200);
      assert.equal(failed.body.data.status, 'CREATE_FAILED');
      assert.equal(failed.body.data.failure_code, 'CARRIER_REJECTED');
      assert.equal(failed.body.data.next_action, 'CREATE_NEW_DRAFT');
      assert.equal((await ownerA.draft(order)).status, 201);
    }
  );

  await t.test(
    'AC-SHP-02-05: no carrier call without a usable account and capability',
    async () => {
      const calls = carrier.calls.create;
      const cases: [string, number, string][] = [
        [await account(A.merchantId, 'VIETTEL_POST'), 422, 'CARRIER_UNSUPPORTED'],
        [await account(A.merchantId, 'JT'), 422, 'CARRIER_UNSUPPORTED'],
        [await account(A.merchantId, 'GHN', 'TESTING'), 400, 'VALIDATION_ERROR'],
        [await account((await shop()).merchantId), 400, 'VALIDATION_ERROR'],
      ];
      const draft = await freshDraft();
      for (const [id, status, code] of cases) {
        const res = await ownerA.create(draft, { version: 1, carrier_account_id: id }, key());
        assert.deepEqual([res.status, res.body.error.code], [status, code]);
      }
      assert.equal(carrier.calls.create, calls);
      assert.equal((await ownerA.read(draft).expect(200)).body.data.status, 'DRAFT');
      assert.equal(await db.shipmentCreateCommand.count({ where: { draft_id: draft } }), 0);
    }
  );

  await t.test('AC-SHP-02-06: another shop reaches neither the draft nor the command', async () => {
    const draft = await freshDraft();
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const res = await ownerB.create(
      draft,
      { version: 1, carrier_account_id: await account(B.merchantId) },
      key()
    );
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.ok(res.body.meta.correlation_id);
    assert.equal(await db.shipmentCreateCommand.count({ where: { merchant_id: B.merchantId } }), 0);
  });

  await t.test('AC-SHP-02-07: session, permission, order scope and account grants', async () => {
    const draft = await freshDraft();
    const body = { version: 1, carrier_account_id: ghn };
    await request(app.getHttpServer()).post(`${route}/${draft}/create`).send(body).expect(401);
    await (await member(A.merchantId, 'WAREHOUSE', ['*'])).create(draft, body, key()).expect(403);
    const { code } = await db.warehouse.findFirstOrThrow({ where: { id: A.w2 } });
    const scoped = await member(A.merchantId, 'OPS_CSKH', [code], ['*']);
    await scoped.create(draft, body, key()).expect(404);
    const ungranted = await member(A.merchantId, 'OPS_CSKH', ['*'], []);
    const denied = await ungranted.create(draft, body, key()).expect(400);
    assert.equal(denied.body.error.fields[0].code, 'ACCOUNT_NOT_USABLE');
    carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: 'GHNTEST005' });
    await scoped.create(await freshDraft(ownerA, A.w2), body, key()).expect(200);
  });

  await t.test('AC-SHP-02-08: transport keeps the envelope and hides nothing', async () => {
    const draft = await freshDraft();
    const dup = await ownerA.create(
      draft,
      `{"version":1,"version":1,"carrier_account_id":"${ghn}"}`,
      key()
    );
    assert.deepEqual([dup.status, dup.body.error.fields[0].code], [400, 'DUPLICATE_KEY']);
    const frac = await ownerA.create(draft, `{"version":1.0,"carrier_account_id":"${ghn}"}`, key());
    assert.deepEqual([frac.status, frac.body.error.fields[0].code], [400, 'NON_INTEGER_NUMBER']);
    const half = await ownerA.create(draft, `{"version":1.5,"carrier_account_id":"${ghn}"}`, key());
    assert.deepEqual([half.status, half.body.error.fields[0].code], [400, 'NON_INTEGER_NUMBER']);
    const bad = await ownerA
      .create('%FF', { version: 1, carrier_account_id: ghn }, key())
      .expect(404);
    assert.equal(bad.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.equal(bad.body.meta.correlation_id, bad.headers['x-correlation-id']);
  });
});
