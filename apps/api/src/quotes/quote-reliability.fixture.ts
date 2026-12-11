import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';

/** Creates a settled cohort plus a cancelled and an out-of-window shipment. */
export async function seedCarrierOutcomes(
  db: PrismaService,
  merchant_id: string,
  carrier_account_id: string,
  count: number
) {
  const order = await db.order.create({
    data: {
      merchant_id,
      order_code: randomUUID(),
      recipient_name: 'Fixture',
      recipient_phone: '0',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const shipment = {
    merchant_id,
    carrier_account_id,
    carrier_code: 'GHN' as const,
    // An unreportable cost total must not prevent counting delivery outcomes.
    charged_fee: BigInt(Number.MAX_SAFE_INTEGER),
    order_id: order.id,
    order_code: order.order_code,
  };
  await db.shipment.createMany({
    data: [
      ...Array.from({ length: count }, (_, index) => ({
        ...shipment,
        tracking_code: randomUUID(),
        current_status:
          (['RETURNED', 'RETURNING', 'LOST', 'DAMAGED'] as const)[index] ?? 'DELIVERED',
      })),
      {
        ...shipment,
        tracking_code: randomUUID(),
        current_status: 'DELIVERED',
        created_at: new Date(0),
      },
      { ...shipment, tracking_code: randomUUID(), current_status: 'CANCELLED' },
    ],
  });
}
