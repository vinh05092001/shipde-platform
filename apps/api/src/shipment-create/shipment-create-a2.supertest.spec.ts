import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { carrier, createHarness } from './shipment-create-fixture.test';
import { ShipmentCreateReconciler } from './shipment-create-reconciler';

test('FEAT-SHP-02 A2 over HTTP + PostgreSQL (AC-SHP-02-09)', async (t) => {
  const { db, app, key, member, shop, freshDraft, A, ownerA, ghn } = await createHarness(
    t,
    async () => {
      const { LabelsModule } = await import('../labels/labels.module');
      const { CARRIER_LABEL_GATEWAY, UnconfirmedLabelGateway } = await import(
        '../labels/label-carrier-gateway'
      );
      return {
        imports: [LabelsModule],
        overrides: [[CARRIER_LABEL_GATEWAY, new UnconfirmedLabelGateway()]],
      };
    }
  );
  const merchants = [A.merchantId];
  t.after(async () => {
    await db.outboxEvent.deleteMany({
      where: { idempotency_key: { startsWith: `com09:outbox:${A.merchantId}:` } },
    });
  });
  const body = { version: 1, carrier_account_id: ghn };
  const shipmentOf = (id: string) =>
    db.shipment.findFirst({ where: { id, merchant_id: A.merchantId } });

  await t.test(
    'a created command writes a DRAFT shipment whose label can be read and printed before pickup',
    async () => {
      const draft = await freshDraft();
      carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: 'ghnA2001' });
      const res = await ownerA.create(draft, body, key()).expect(200);
      assert.equal(res.body.data.status, 'CREATED');
      const shipment = await shipmentOf(res.body.data.shipment_id);
      assert.equal(shipment?.tracking_code, 'GHNA2001');
      assert.equal(shipment?.carrier_account_id, ghn);
      assert.equal(shipment?.cod_amount, 300000n);
      assert.equal(shipment?.current_status, 'DRAFT');
      const shipmentId = res.body.data.shipment_id;
      const label = await ownerA.label(shipmentId).expect(200);
      assert.equal(label.body.data.status, 'DRAFT');
      assert.deepEqual(label.body.data.barcode, { symbology: 'CODE128', value: 'GHNA2001' });
      const printed = await ownerA.printLabels([shipmentId]).expect(200);
      assert.equal(printed.body.data.items[0].print_number, 1);
      assert.deepEqual(printed.body.data.items[0].label.barcode, label.body.data.barcode);
    }
  );

  await t.test(
    'an unknown outcome is notified once and settled by a person with audit',
    async () => {
      const draft = await freshDraft();
      const k = key();
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const unknown = await ownerA.create(draft, body, k).expect(200);
      const id = unknown.body.data.command_id;
      const notices = await db.outboxEvent.findMany({
        where: { idempotency_key: { startsWith: `com09:outbox:${A.merchantId}:EVT-COM-09-05:` } },
      });
      assert.equal(
        notices.filter((n) => (n.payload as { source: { id: string } }).source.id === id).length,
        1
      );
      // Not waiting for a person yet: the settle is refused and nothing changes.
      const early = await ownerA.settle(draft, { attempt: 1, outcome: 'NOT_CREATED' }).expect(409);
      assert.equal(early.body.error.code, 'RECONCILIATION_NOT_REQUIRED');
      carrier.lookup_supported = false;
      const manual = await ownerA.create(draft, body, k).expect(200);
      carrier.lookup_supported = true;
      assert.equal(manual.body.data.next_action, 'MANUAL_RECONCILIATION');
      const settle = { attempt: 1, outcome: 'CREATED', waybill_code: 'GHNA2002' };
      const stale = await ownerA.settle(draft, { ...settle, attempt: 2 }).expect(409);
      assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
      const settled = await ownerA.settle(draft, settle).expect(200);
      assert.equal(settled.body.data.status, 'CREATED');
      assert.ok(await shipmentOf(settled.body.data.shipment_id));
      // A repeated click returns the same command; nothing is written twice.
      const again = await ownerA.settle(draft, settle).expect(200);
      assert.equal(again.body.data.shipment_id, settled.body.data.shipment_id);
      const audits = await db.auditLog.findMany({
        where: {
          merchant_id: A.merchantId,
          entity_id: id,
          action: 'SHIPMENT_CREATE_MANUAL_SETTLED',
        },
      });
      assert.equal(audits.length, 1);
      assert.equal(audits[0].user_id !== null, true);
      assert.equal(JSON.stringify(audits[0].new_value).includes('GHNA2002'), false);
    }
  );

  await t.test('a person confirms not created; the order takes a new draft', async () => {
    const draft = await freshDraft();
    const k = key();
    carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
    await ownerA.create(draft, body, k).expect(200);
    carrier.lookup_supported = false;
    await ownerA.create(draft, body, k).expect(200);
    carrier.lookup_supported = true;
    const failed = await ownerA.settle(draft, { attempt: 1, outcome: 'NOT_CREATED' }).expect(200);
    assert.deepEqual(
      [failed.body.data.status, failed.body.data.failure_code, failed.body.data.next_action],
      ['CREATE_FAILED', 'CONFIRMED_NOT_CREATED', 'CREATE_NEW_DRAFT']
    );
  });

  await t.test('guards: another shop gets 404, a role without the permission 403', async () => {
    const draft = await freshDraft();
    const other = await member((await shop()).merchantId);
    const res = await other.settle(draft, { attempt: 1, outcome: 'NOT_CREATED' }).expect(404);
    assert.equal(res.body.error.code, 'RESOURCE_NOT_FOUND');
    const warehouse = await member(A.merchantId, 'WAREHOUSE', ['*']);
    await warehouse.settle(draft, { attempt: 1, outcome: 'NOT_CREATED' }).expect(403);
  });

  await t.test('the background reconciler confirms a found order without a request', async () => {
    const draft = await freshDraft();
    carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
    const unknown = await ownerA.create(draft, body, key()).expect(200);
    const creates = carrier.calls.create;
    carrier.lookups.push({ kind: 'FOUND', waybill_code: 'GHNA2003' });
    const run = await app.get(ShipmentCreateReconciler).sweep({ merchants });
    assert.equal(run.failed, 0);
    const row = await db.shipmentCreateCommand.findFirstOrThrow({
      where: { id: unknown.body.data.command_id, merchant_id: A.merchantId },
    });
    assert.equal(row.status, 'CREATED');
    assert.equal((await shipmentOf(row.shipment_id ?? ''))?.tracking_code, 'GHNA2003');
    assert.equal(carrier.calls.create, creates);
  });
});
