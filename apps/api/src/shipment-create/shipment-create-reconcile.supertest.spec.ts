import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { RECONCILE_WINDOW_MS } from './shipment-create-policy';
import { carrier, createHarness } from './shipment-create-fixture.test';

test('FEAT-SHP-02 unknown create outcomes over HTTP + PostgreSQL', async (t) => {
  const { db, key, member, freshDraft, A, ownerA, ghn } = await createHarness(t);

  await t.test(
    'AC-SHP-02-03: an unknown outcome is reconciled by lookup before any retry',
    async () => {
      const draft = await freshDraft();
      const k = key();
      const body = { version: 1, carrier_account_id: ghn };
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const unknown = await ownerA.create(draft, body, k).expect(200);
      assert.equal(unknown.body.data.status, 'CREATE_OUTCOME_UNKNOWN');
      assert.equal(unknown.body.data.next_action, 'REMOTE_RECONCILIATION');
      assert.equal(
        (await ownerA.read(draft).expect(200)).body.data.status,
        'CREATE_OUTCOME_UNKNOWN'
      );
      const creates = carrier.calls.create;
      // Not found inside the window proves nothing: still unknown, and create is not called again.
      carrier.lookups.push({ kind: 'NOT_FOUND' });
      const waiting = await ownerA.create(draft, body, k).expect(200);
      assert.equal(waiting.body.data.status, 'CREATE_OUTCOME_UNKNOWN');
      assert.equal(carrier.calls.create, creates);
      // Past the window a verified not-found allows one more attempt with the same client reference.
      const id = unknown.body.data.command_id;
      await db.shipmentCreateCommand.updateMany({
        where: { id, merchant_id: A.merchantId },
        data: { claimed_at: new Date(Date.now() - RECONCILE_WINDOW_MS - 1000) },
      });
      carrier.lookups.push({ kind: 'NOT_FOUND' });
      carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: 'GHNTEST003' });
      const retried = await ownerA.create(draft, body, k).expect(200);
      assert.equal(carrier.calls.create, creates + 1);
      assert.deepEqual(
        [retried.body.data.status, retried.body.data.attempt, retried.body.data.client_reference],
        ['CREATED', 2, unknown.body.data.client_reference]
      );
      // Found by client reference: created without another create call.
      const other = await freshDraft();
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const k2 = key();
      await ownerA.create(other, body, k2).expect(200);
      carrier.lookups.push({ kind: 'FOUND', waybill_code: 'GHNTEST004' });
      const found = await ownerA.create(other, body, k2).expect(200);
      assert.equal(found.body.data.waybill_code, 'GHNTEST004');
      assert.equal(carrier.calls.create, creates + 2);
      // A carrier without lookup leaves it to a person.
      const manualDraft = await freshDraft();
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const k3 = key();
      await ownerA.create(manualDraft, body, k3).expect(200);
      carrier.lookup_supported = false;
      const manual = await ownerA.create(manualDraft, body, k3).expect(200);
      carrier.lookup_supported = true;
      assert.equal(manual.body.data.next_action, 'MANUAL_RECONCILIATION');
      assert.equal(carrier.calls.create, creates + 3);
    }
  );

  await t.test(
    'AC-SHP-02-03: a replay reaches the carrier only for an actor granted the account',
    async () => {
      const draft = await freshDraft();
      const body = { version: 1, carrier_account_id: ghn };
      const k = key();
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const unknown = await ownerA.create(draft, body, k).expect(200);
      // The draft status column holds the 22-character state (VARCHAR(24)).
      const row = await db.shipmentDraft.findFirstOrThrow({
        where: { id: draft, merchant_id: A.merchantId },
      });
      assert.equal(row.status, 'CREATE_OUTCOME_UNKNOWN');
      await db.shipmentCreateCommand.updateMany({
        where: { id: unknown.body.data.command_id, merchant_id: A.merchantId },
        data: { claimed_at: new Date(Date.now() - RECONCILE_WINDOW_MS - 1000) },
      });
      const calls = { ...carrier.calls };
      const ungranted = await member(A.merchantId, 'OPS_CSKH', ['*'], []);
      const denied = await ungranted.create(draft, body, k).expect(400);
      assert.equal(denied.body.error.fields[0].code, 'ACCOUNT_NOT_USABLE');
      assert.deepEqual(carrier.calls, calls);
      // An account bound to another warehouse stops the lineage for a person, with no new attempt.
      await db.carrierAccount.updateMany({
        where: { id: ghn, merchant_id: A.merchantId },
        data: { warehouse_id: A.w2 },
      });
      carrier.lookups.push({ kind: 'NOT_FOUND' });
      const manual = await ownerA.create(draft, body, k).expect(200);
      await db.carrierAccount.updateMany({
        where: { id: ghn, merchant_id: A.merchantId },
        data: { warehouse_id: null },
      });
      assert.deepEqual(
        [manual.body.data.next_action, manual.body.data.attempt, carrier.calls.create],
        ['MANUAL_RECONCILIATION', 1, calls.create]
      );
    }
  );
});
