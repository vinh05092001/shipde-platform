import { strict as assert } from 'node:assert';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { carrier, createHarness } from './shipment-create-fixture.test';

/**
 * FEAT-ADR-02 AC-ADR-02-09 over HTTP + PostgreSQL: the create path reads the real carrier address
 * mapping (the harness default stub is replaced by `readResolution`).
 */
test('FEAT-ADR-02 A3 create stops before the carrier on NOT_MAPPED', async (t) => {
  const { db, key, sourceOrder, freshDraft, A, ownerA, ghn } = await createHarness(t, async () => {
    const gate = await import('../carrier-address-mapping/carrier-address-gate');
    return {
      imports: [],
      overrides: [[gate.CARRIER_ADDRESS_READER, gate.defaultCarrierAddressReader]],
    };
  });
  // A synthetic GHN version effective now: province 79 and district 760 mapped, ward 26734 not.
  // A random start keeps (carrier_code, effective_from) unique across concurrent runs.
  const now = Date.now();
  const version = await db.carrierAddressMappingVersion.create({
    data: {
      carrierCode: 'GHN',
      version: `A3-${randomUUID().slice(0, 8)}`,
      effectiveFrom: new Date(now - 3_600_000 - randomInt(600_000)),
      effectiveTo: new Date(now + 3_600_000),
      source: 'synthetic FEAT-ADR-02 A3 supertest',
      evidenceRef: 'synthetic',
      entries: {
        create: [
          { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: 'X-P79' },
          { level: 'DISTRICT', canonicalCode: '760', carrierIdentifier: 'X-D760' },
        ],
      },
    },
  });
  t.after(async () => {
    await db.carrierAddressMapping.deleteMany({ where: { versionId: version.id } });
    await db.carrierAddressMappingVersion.delete({ where: { id: version.id } });
  });
  const sent: Record<string, unknown>[] = [];
  const scripted = carrier.create;
  carrier.create = async function (this: typeof carrier, req?: unknown) {
    sent.push(req as Record<string, unknown>);
    return scripted.call(this);
  };
  t.after(() => {
    carrier.create = scripted;
  });
  const body = { version: 1, carrier_account_id: ghn };

  await t.test(
    'AC-ADR-02-09: an unmapped ward is refused with its level; nothing is sent',
    async () => {
      const draft = await freshDraft();
      const before = carrier.calls.create;
      const res = await ownerA.create(draft, body, key()).expect(422);
      assert.equal(res.body.error.code, 'CARRIER_ADDRESS_NOT_MAPPED');
      assert.equal(res.body.error.retryable, false);
      assert.deepEqual(
        res.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
        [['recipient_address.ward', 'NOT_MAPPED']]
      );
      assert.ok(res.body.meta.correlation_id);
      assert.equal(carrier.calls.create, before);
      assert.equal((await ownerA.read(draft).expect(200)).body.data.status, 'DRAFT');
      assert.equal(await db.shipmentCreateCommand.count({ where: { draft_id: draft } }), 0);
    }
  );

  await t.test(
    'AC-ADR-02-09: an order without confirmed codes is refused before lookup',
    async () => {
      const order = await sourceOrder(A.merchantId, A.w1);
      await db.order.update({
        where: { id: order },
        data: {
          recipient_address_reference: null,
          recipient_province_code: null,
          recipient_district_code: null,
          recipient_ward_code: null,
        },
      });
      const drafted = await ownerA.draft(order);
      assert.equal(drafted.status, 201);
      const before = carrier.calls.create;
      const res = await ownerA.create(drafted.body.data.id, body, key()).expect(422);
      assert.equal(res.body.error.next_action, 'CONFIRM_ADDRESS');
      assert.deepEqual(
        res.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
        [['recipient_address', 'NOT_CONFIRMED']]
      );
      assert.equal(carrier.calls.create, before);
    }
  );

  await t.test('AC-ADR-02-09: once every level maps, the carrier gets identifiers', async () => {
    await db.carrierAddressMapping.create({
      data: {
        versionId: version.id,
        level: 'WARD',
        canonicalCode: '26734',
        carrierIdentifier: 'X-W26734',
      },
    });
    const draft = await freshDraft();
    carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: `GHNA3${randomInt(1e6)}` });
    const res = await ownerA.create(draft, body, key()).expect(200);
    assert.equal(res.body.data.status, 'CREATED');
    assert.deepEqual(sent.at(-1)?.recipient_address, {
      mapping_version: version.version,
      province: 'X-P79',
      district: 'X-D760',
      ward: 'X-W26734',
    });
  });
});
