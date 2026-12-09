import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createLocalTestDatabase } from '@shipde/testkit';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import { ViettelStatus } from './viettel-status';

const account = randomUUID(),
  merchant = randomUUID(),
  reference = 'SD' + randomUUID().replaceAll('-', '').toUpperCase();
const target = {
  merchant_id: merchant,
  carrier_account_id: account,
  carrier_code: 'VIETTEL_POST',
  environment: 'sandbox',
  client_reference: reference,
  tracking_code: '12345',
};
const vault = new CarrierVault(randomBytes(32));
const when = new Date('2026-12-09T01:30:00Z');
const tokenFor = (id: string, version = 1) => vault.webhookSecret(id, version).toString('hex');
function notification(token = tokenFor(account), status = 501) {
  return Buffer.from(
    JSON.stringify({
      TOKEN: token,
      DATA: {
        ORDER_NUMBER: 12345,
        ORDER_REFERENCE: reference,
        ORDER_STATUS: status,
        ORDER_STATUSDATE: '09/12/2026 08:30:00',
        NOTE: 'private',
      },
    })
  );
}

test('authenticated callbacks received before shipment creation reconcile once and project on delivery', async () => {
  const local = await createLocalTestDatabase(PrismaService, { TEST_DB: 'local' });
  const db = local.prisma;
  try {
    const registry = new CapabilityRegistry(db);
    const status = new ViettelStatus(db, vault, registry, 'sandbox');
    await db.merchant.create({ data: { id: merchant, code: merchant, name: 'VTP test' } });
    await db.carrierAccount.create({
      data: {
        id: account,
        merchant_id: merchant,
        carrier_code: 'VIETTEL_POST',
        label: 'inventory',
        encrypted_credentials: randomUUID(),
        environment: 'sandbox',
        status: 'ACTIVE',
        permission_profile: 'OBSERVE',
        external_account_ref: '21',
      },
    });
    const receive = (token = tokenFor(account), version = '1') =>
      status.receive(account, version, notification(token), when.getTime());
    await assert.rejects(receive(tokenFor(randomUUID())), { code: 'WEBHOOK_SIGNATURE_INVALID' });
    await assert.rejects(receive(tokenFor(account, 2), '2'), { code: 'WEBHOOK_SIGNATURE_INVALID' });
    await assert.rejects(receive(), { code: 'WEBHOOK_SIGNATURE_INVALID' });
    assert.equal(await db.viettelPostStatusEvent.count(), 0);
    await registry.record({
      merchant_id: merchant,
      account_id: account,
      environment: 'sandbox',
      capability: 'STATUS_WEBHOOK',
      support: 'SUPPORTED',
      evidence_level: 'VERIFIED_PARTNER',
      source: 'PARTNER_CONFIRMATION',
      observed_at: when,
    });
    await assert.rejects(receive(), { code: 'SERVICE_UNAVAILABLE' });
    assert.deepEqual(await status.byReference(target), { kind: 'FOUND', waybill_code: '12345' });
    // D8: another shop's account can never answer this lookup, so it goes to MANUAL.
    assert.deepEqual(await status.byReference({ ...target, merchant_id: randomUUID() }), {
      kind: 'UNSUPPORTED',
    });
    // D8: this active account with status webhooks waits for evidence of another reference.
    assert.deepEqual(
      await status.byReference({ ...target, client_reference: 'SD' + '0'.repeat(32) }),
      {
        kind: 'UNKNOWN',
      }
    );
    const order = await db.order.create({
      data: {
        merchant_id: merchant,
        order_code: 'TEST',
        created_at: when,
        recipient_name: 'Test',
        recipient_phone: '000',
        recipient_address: 'Test',
        recipient_province: 'Test',
      },
    });
    const shipment = await db.shipment.create({
      data: {
        merchant_id: merchant,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'VIETTEL_POST',
        carrier_account_id: account,
        tracking_code: '12345',
      },
    });
    assert.deepEqual(await receive(), { status: 'DUPLICATE' });
    assert.deepEqual(await receive(), { status: 'DUPLICATE' });
    assert.equal(await db.viettelPostStatusEvent.count({ where: { projected: true } }), 1);
    assert.deepEqual(
      await db.shipmentEvent.findMany({
        where: { shipment_id: shipment.id },
        select: { normalized_status: true, occurred_at: true, source: true, raw_payload: true },
      }),
      [{ normalized_status: 'DELIVERED', occurred_at: when, source: 'WEBHOOK', raw_payload: null }]
    );
  } finally {
    await local.close();
  }
});

test('reconciliation uses only positive account-scoped evidence and leaves missing or conflicting status unknown', async () => {
  let waybills: { waybill: string }[] = [];
  let scans: { raw_status: string; occurred_at: Date }[] = [];
  const scope = {
    merchant_id: merchant,
    carrier_account_id: account,
    environment: 'sandbox',
    account: { carrier_code: 'VIETTEL_POST', status: 'ACTIVE', environment: 'sandbox' },
  };
  const active = true;
  const decision = { allowed: true };
  const registry = {
    check: async () => decision,
  } as unknown as CapabilityRegistry;
  const db = {
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    carrierAccount: {
      findFirst: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, {
          merchant_id: merchant,
          id: account,
          carrier_code: 'VIETTEL_POST',
          environment: 'sandbox',
          status: 'ACTIVE',
        });
        return active ? { id: account } : null;
      },
    },
    viettelPostStatusEvent: {
      groupBy: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { ...scope, client_reference: reference });
        return waybills;
      },
      findMany: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { ...scope, waybill: '12345' });
        return scans;
      },
    },
  };
  const status = new ViettelStatus(db as unknown as PrismaService, vault, registry, 'sandbox');
  const unknown = { kind: 'UNKNOWN' };
  const unsupported = { kind: 'UNSUPPORTED' };
  assert.deepEqual(await status.byReference(target), unknown);
  waybills = [{ waybill: '12345' }];
  assert.deepEqual(await status.byReference(target), { kind: 'FOUND', waybill_code: '12345' });
  waybills.push({ waybill: '54321' });
  assert.deepEqual(await status.byReference(target), unknown);
  assert.deepEqual(await status.detail(target), unknown);
  scans = [{ raw_status: '105', occurred_at: when }];
  assert.deepEqual(await status.detail(target), unknown);
  scans = [{ raw_status: '107', occurred_at: when }];
  assert.deepEqual(await status.detail(target), { kind: 'CANCELLED' });
  // D8: a lookup in another environment can never be answered here.
  assert.deepEqual(await status.detail({ ...target, environment: 'production' }), unsupported);
  assert.deepEqual(await status.byReference({ ...target, environment: 'production' }), unsupported);
  scans.push({ raw_status: '105', occurred_at: when });
  assert.deepEqual(await status.detail(target), unknown);
});

test('D8: without evidence, an inactive account or a refused status webhook is UNSUPPORTED', async () => {
  let active = true;
  let decision: { allowed: boolean; outcome?: string } = { allowed: true };
  const db = {
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    carrierAccount: { findFirst: async () => (active ? { id: account } : null) },
    viettelPostStatusEvent: { groupBy: async () => [], findMany: async () => [] },
  };
  const registry = { check: async () => decision } as unknown as CapabilityRegistry;
  const status = new ViettelStatus(db as unknown as PrismaService, vault, registry, 'sandbox');
  assert.deepEqual(await status.byReference(target), { kind: 'UNKNOWN' });
  assert.deepEqual(await status.detail(target), { kind: 'UNKNOWN' });
  decision = { allowed: false, outcome: 'TEMPORARILY_UNAVAILABLE' };
  assert.deepEqual(await status.byReference(target), { kind: 'UNKNOWN' });
  decision = { allowed: false, outcome: 'UNSUPPORTED' };
  assert.deepEqual(await status.byReference(target), { kind: 'UNSUPPORTED' });
  assert.deepEqual(await status.detail(target), { kind: 'UNSUPPORTED' });
  decision = { allowed: true };
  active = false;
  assert.deepEqual(await status.byReference(target), { kind: 'UNSUPPORTED' });
  assert.deepEqual(await status.detail(target), { kind: 'UNSUPPORTED' });
});
