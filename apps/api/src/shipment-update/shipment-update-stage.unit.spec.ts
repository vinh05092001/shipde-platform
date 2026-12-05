import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { assertBeforePickup } from './shipment-update-stage';

const SHOP = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';

/** A shipment with a stored status, an optional latest event status and an optional handover. */
function tx(stored: string | null, event?: string, handedOver = false) {
  return {
    shipment: {
      findFirst: async () => (stored ? { id: SHOP, current_status: stored } : null),
    },
    shipmentEvent: {
      findFirst: async () =>
        event
          ? {
              id: SHOP,
              raw_status: 'x',
              normalized_status: event,
              occurred_at: new Date(),
              received_at: new Date(),
              source: 'POLL',
            }
          : null,
    },
    pickupHandoverItem: { findFirst: async () => (handedOver ? { id: SHOP } : null) },
  } as unknown as Prisma.TransactionClient;
}

async function outcome(client: Prisma.TransactionClient) {
  try {
    await assertBeforePickup(client, SHOP, SHOP);
    return 'ALLOWED';
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 409);
    return error.code;
  }
}

describe('FEAT-SHP-05 A2 statuses after CREATED (AC-SHP-05-09)', () => {
  it('allows READY_TO_PICK (stored DRAFT or PICKING) and refuses later states', async () => {
    assert.equal(await outcome(tx('DRAFT')), 'ALLOWED');
    assert.equal(await outcome(tx('DRAFT', 'PICKING')), 'ALLOWED');
    assert.equal(await outcome(tx('PICKING')), 'ALLOWED');
    // Tracking can append a transit event without moving the stored status.
    assert.equal(await outcome(tx('PICKING', 'IN_TRANSIT')), 'SHIPMENT_NOT_UPDATABLE');
    assert.equal(await outcome(tx('DELIVERED')), 'SHIPMENT_NOT_UPDATABLE');
    assert.equal(await outcome(tx('CANCELLED')), 'SHIPMENT_NOT_UPDATABLE');
    // A recorded handover closes it; so does a linked row that cannot be read.
    assert.equal(await outcome(tx('PICKING', undefined, true)), 'SHIPMENT_NOT_UPDATABLE');
    assert.equal(await outcome(tx(null)), 'SHIPMENT_NOT_UPDATABLE');
  });
});
