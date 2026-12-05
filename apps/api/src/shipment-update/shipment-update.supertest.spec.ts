import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import { carrier, createHarness, route } from '../shipment-create/shipment-create-fixture.test';

/** Scripted update adapter: each call takes the next queued answer (a function throws). */
const updater = {
  answers: [] as unknown[],
  calls: 0,
  last: null as Record<string, unknown> | null,
  supported: true,
  supportsUpdate(code: string) {
    return this.supported && code !== 'JT';
  },
  async update(req: Record<string, unknown>) {
    this.calls++;
    this.last = req;
    const answer = this.answers.shift();
    if (typeof answer === 'function') throw new Error('carrier timeout');
    return answer;
  },
  // A2: the carrier's current parcel content, read back by the background reconciler.
  lookups: [] as unknown[],
  lookupSupported: false,
  supportsLookup() {
    return this.lookupSupported;
  },
  async lookup() {
    return this.lookups.shift();
  },
};

test('FEAT-SHP-05 update a created shipment over HTTP + PostgreSQL', async (t) => {
  const { db, app, key, account, shop, member, freshDraft, A, ownerA, ghn } = await createHarness(
    t,
    async () => {
      const { ShipmentUpdateModule } = await import('./shipment-update.module');
      const { CARRIER_UPDATE_GATEWAY } = await import('./carrier-update-gateway');
      return { imports: [ShipmentUpdateModule], overrides: [[CARRIER_UPDATE_GATEWAY, updater]] };
    }
  );
  // Stop the timer so queued lookups are consumed only by explicit sweeps (FEAT-SHP-02 D13).
  const { ShipmentUpdateReconciler } = await import('./shipment-update-reconciler');
  const reconciler = app.get(ShipmentUpdateReconciler);
  reconciler.onModuleDestroy();
  const update = (who: typeof ownerA, id: string, body: object | string, k?: string) =>
    who.create(id, body, k, 'update');
  async function shipped(w = A.w1, acct = ghn) {
    const draft = await freshDraft(ownerA, w);
    carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: `GHN${randomUUID().slice(0, 8)}` });
    const res = await ownerA.create(draft, { version: 1, carrier_account_id: acct }, key());
    assert.equal(res.body.data.status, 'CREATED');
    return draft;
  }
  const commands = (draft_id: string) => db.shipmentUpdateCommand.count({ where: { draft_id } });

  await t.test('AC-SHP-05-01: a note change is applied once and becomes current', async () => {
    const draft = await shipped();
    updater.answers.push({ kind: 'SUCCEEDED' });
    const k = key();
    const first = await update(ownerA, draft, { version: 1, note: 'Gọi trước' }, k).expect(200);
    assert.equal(first.headers['cache-control'], 'private, no-store');
    assert.deepEqual(first.body.data, {
      ...first.body.data,
      draft_id: draft,
      base_version: 1,
      new_version: 2,
      status: 'UPDATED',
      changed_fields: ['note'],
      price_affecting: false,
      requote_status: 'NOT_NEEDED',
      fee_vnd: null,
      next_action: null,
    });
    assert.match(String(updater.last?.client_reference), /^SD[0-9A-F]{32}$/);
    const calls = updater.calls;
    const again = await update(ownerA, draft, { version: 1, note: 'Gọi trước' }, k).expect(200);
    assert.deepEqual(again.body.data, first.body.data);
    assert.equal(updater.calls, calls);
    const other = await update(ownerA, draft, { version: 1, note: 'Khác' }, k).expect(409);
    assert.equal(other.body.error.code, 'IDEMPOTENCY_CONFLICT');
    const read = (await ownerA.read(draft).expect(200)).body.data;
    assert.deepEqual([read.status, read.version, read.note], ['CREATED', 2, 'Gọi trước']);
  });

  await t.test('AC-SHP-05-02: status, version and key constraints', async () => {
    const draft = await freshDraft();
    const notYet = await update(ownerA, draft, { version: 1, note: 'x' }, key()).expect(409);
    assert.deepEqual(
      [notYet.body.error.code, notYet.body.error.next_action],
      ['SHIPMENT_NOT_UPDATABLE', 'EDIT_DRAFT']
    );
    const created = await shipped();
    const stale = await update(ownerA, created, { version: 2, note: 'x' }, key()).expect(409);
    assert.deepEqual(
      [stale.body.error.code, stale.body.error.current_version],
      ['VERSION_CONFLICT', 1]
    );
    await update(ownerA, created, { version: 1, note: 'x' }).expect(400);
    assert.equal(await commands(created), 0);
  });

  await t.test('AC-SHP-05-03: a price-affecting change requires a confirmed requote', async () => {
    const draft = await shipped();
    const calls = updater.calls;
    const refused = await update(ownerA, draft, { version: 1, weight_gram: 900 }, key());
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, 'REQUOTE_REQUIRED');
    assert.deepEqual(refused.body.error.price_affecting_fields, ['weight_gram']);
    assert.deepEqual([updater.calls, await commands(draft)], [calls, 0]);
    updater.answers.push({ kind: 'SUCCEEDED', fee_vnd: 32000 });
    const body = { version: 1, weight_gram: 900, confirm_requote: true };
    const quoted = (await update(ownerA, draft, body, key()).expect(200)).body.data;
    assert.deepEqual([quoted.requote_status, quoted.fee_vnd], ['REQUOTED', 32000]);
    updater.answers.push({ kind: 'SUCCEEDED' });
    const sized = { version: 2, length_cm: 20, width_cm: 10, height_cm: 5, confirm_requote: true };
    const bare = (await update(ownerA, draft, sized, key()).expect(200)).body.data;
    assert.deepEqual(
      [bare.requote_status, bare.fee_vnd, bare.next_action],
      ['REQUOTE_REQUIRED', null, 'REQUOTE']
    );
    assert.equal((await ownerA.read(draft)).body.data.weight_gram, 900);
  });

  await t.test('AC-SHP-05-04: a rejected update leaves the shipment as it was', async () => {
    const draft = await shipped();
    updater.answers.push({ kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' });
    const body = { version: 1, cod_vnd: 1000, confirm_requote: true };
    const failed = (await update(ownerA, draft, body, key()).expect(200)).body.data;
    assert.deepEqual([failed.status, failed.failure_code], ['UPDATE_FAILED', 'CARRIER_REJECTED']);
    const read = (await ownerA.read(draft)).body.data;
    assert.deepEqual([read.version, read.cod_vnd], [1, 300000]);
    updater.answers.push({ kind: 'SUCCEEDED' });
    const next = (await update(ownerA, draft, { version: 1, note: 'y' }, key()).expect(200)).body;
    assert.deepEqual([next.data.base_version, next.data.new_version], [1, 3]);
  });

  await t.test('AC-SHP-05-05: an unanswered update is unknown and blocks the next', async () => {
    const draft = await shipped();
    updater.answers.push(() => undefined);
    const lost = (await update(ownerA, draft, { version: 1, note: 'z' }, key()).expect(200)).body;
    assert.deepEqual(
      [lost.data.status, lost.data.next_action],
      ['UPDATE_OUTCOME_UNKNOWN', 'MANUAL_RECONCILIATION']
    );
    const blocked = await update(ownerA, draft, { version: 1, note: 'w' }, key()).expect(409);
    assert.equal(blocked.body.error.code, 'SHIPMENT_UPDATE_IN_PROGRESS');
    assert.equal((await ownerA.read(draft)).body.data.version, 1);
  });

  await t.test('AC-SHP-05-06: no write or carrier call without the capability', async () => {
    const acct = await account(A.merchantId);
    const draft = await shipped(A.w1, acct);
    const calls = updater.calls;
    updater.supported = false;
    const none = await update(ownerA, draft, { version: 1, note: 'n' }, key());
    updater.supported = true;
    assert.deepEqual([none.status, none.body.error.code], [422, 'CARRIER_UNSUPPORTED']);
    await db.carrierCapabilityEvidence.create({
      data: {
        id: randomUUID(),
        merchant_id: A.merchantId,
        account_id: acct,
        environment: 'sandbox',
        capability: 'UPDATE_COD',
        support: 'TEMPORARILY_UNAVAILABLE',
        evidence_level: 'VERIFIED_PARTNER',
        source: 'CARRIER_CALL',
        observed_at: new Date(),
      },
    });
    const body = { version: 1, cod_vnd: 5000, confirm_requote: true };
    const cod = await update(ownerA, draft, body, key());
    assert.deepEqual(
      [cod.status, cod.body.error.code, cod.body.error.retryable],
      [422, 'CARRIER_UNAVAILABLE', true]
    );
    assert.deepEqual([updater.calls, await commands(draft)], [calls, 0]);
    const versions = await db.shipmentDraftVersion.count({ where: { draft_id: draft } });
    assert.equal(versions, 1);
  });

  await t.test('AC-SHP-05-07: another shop and malformed transport get the envelope', async () => {
    const draft = await shipped();
    const B = await shop();
    const ownerB = await member(B.merchantId);
    const res = await update(ownerB, draft, { version: 1, note: 'b' }, key()).expect(404);
    assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.ok(res.body.meta.correlation_id);
    assert.equal(await db.shipmentUpdateCommand.count({ where: { merchant_id: B.merchantId } }), 0);
    const dup = await update(ownerA, draft, '{"version":1,"note":"a","note":"b"}', key());
    assert.deepEqual([dup.status, dup.body.error.fields[0].code], [400, 'DUPLICATE_KEY']);
    const bad = await update(ownerA, '%FF', { version: 1, note: 'x' }, key()).expect(404);
    assert.equal(bad.body.meta.correlation_id, bad.headers['x-correlation-id']);
    assert.equal(await commands(draft), 0);
  });

  await t.test('AC-SHP-05-08: session, permission, order scope and account grant', async () => {
    const draft = await shipped();
    const body = { version: 1, note: 'g' };
    await request(app.getHttpServer()).post(`${route}/${draft}/update`).send(body).expect(401);
    const warehouse = await member(A.merchantId, 'WAREHOUSE', ['*']);
    await update(warehouse, draft, body, key()).expect(403);
    const { code } = await db.warehouse.findFirstOrThrow({ where: { id: A.w2 } });
    await update(await member(A.merchantId, 'OPS_CSKH', [code], ['*']), draft, body, key()).expect(
      404
    );
    const ungranted = await member(A.merchantId, 'OPS_CSKH', ['*'], []);
    const denied = await update(ungranted, draft, body, key()).expect(400);
    assert.equal(denied.body.error.fields[0].code, 'ACCOUNT_NOT_USABLE');
    assert.equal(await commands(draft), 0);
  });

  await t.test('AC-SHP-05-09: an unknown update is settled from the carrier state', async () => {
    const draft = await shipped();
    updater.lookupSupported = true;
    try {
      updater.answers.push(() => undefined);
      const k = key();
      const body = { version: 1, weight_gram: 900, confirm_requote: true };
      const lost = (await update(ownerA, draft, body, k).expect(200)).body.data;
      assert.deepEqual(
        [lost.status, lost.next_action],
        ['UPDATE_OUTCOME_UNKNOWN', 'REMOTE_RECONCILIATION']
      );
      const calls = updater.calls;
      updater.lookups.push({ kind: 'FOUND', content: { weight_gram: 900 }, fee_vnd: 41000 });
      const run = await reconciler.sweep({ merchants: [A.merchantId] });
      assert.deepEqual([run.settled, run.failed], [1, 0]);
      const settled = (await update(ownerA, draft, body, k).expect(200)).body.data;
      assert.deepEqual(
        [settled.status, settled.requote_status, settled.fee_vnd],
        ['UPDATED', 'REQUOTED', 41000]
      );
      assert.equal(updater.calls, calls);
      const read = (await ownerA.read(draft).expect(200)).body.data;
      assert.deepEqual([read.version, read.weight_gram], [2, 900]);
    } finally {
      updater.lookupSupported = false;
    }
  });

  await t.test('AC-SHP-05-09: READY_TO_PICK can be updated, later states cannot', async () => {
    const draft = await shipped();
    const { shipment_id } = await db.shipmentCreateCommand.findFirstOrThrow({
      where: { draft_id: draft, merchant_id: A.merchantId },
    });
    assert.ok(shipment_id);
    const move = (current_status: 'PICKING' | 'IN_TRANSIT') =>
      db.shipment.updateMany({
        where: { id: shipment_id, merchant_id: A.merchantId },
        data: { current_status },
      });
    await move('PICKING');
    updater.answers.push({ kind: 'SUCCEEDED' });
    const ok = (await update(ownerA, draft, { version: 1, note: 'p' }, key()).expect(200)).body;
    assert.equal(ok.data.status, 'UPDATED');
    await move('IN_TRANSIT');
    const calls = updater.calls;
    const late = await update(ownerA, draft, { version: 2, note: 'q' }, key()).expect(409);
    assert.deepEqual(
      [late.body.error.code, late.body.error.next_action],
      ['SHIPMENT_NOT_UPDATABLE', 'CONTACT_CARRIER']
    );
    assert.deepEqual([updater.calls, await commands(draft)], [calls, 1]);
  });
});
