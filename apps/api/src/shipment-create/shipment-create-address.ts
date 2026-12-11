import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  type AddressGate,
  type CarrierAddressReader,
  gateAddress,
} from '../carrier-address-mapping/carrier-address-gate';

import { ghtkAddress } from '../ghtk/ghtk-address';
import { orderOrigin } from '../orders/order-scope';
import type { CarrierCreateRequest } from './carrier-create-gateway';

type Refused = Extract<AddressGate, { mapped: false }> & { pickupSide?: true };
type CreateAddress =
  | Refused
  | (Extract<AddressGate, { mapped: true }> & {
      pickup?: CarrierCreateRequest['pickup'];
    });
const pickupMissing: Refused = {
  mapped: false,
  reason: 'NOT_CONFIRMED',
  level: null,
  pickupSide: true,
};

/**
 * The draft's order recipient address, as confirmed and stored by FEAT-ADR-01 A2, resolved to the
 * carrier's identifiers at `at` on the claim transaction (FEAT-ADR-02 D10). An order without
 * confirmed codes is NOT_CONFIRMED; nothing is looked up for it.
 */
export async function recipientAddress(
  read: CarrierAddressReader,
  tx: Prisma.TransactionClient,
  draft: { merchant_id: string; draft_id: string },
  carrier_code: string,
  at: Date
): Promise<CreateAddress> {
  const row = await tx.shipmentDraft.findFirst({
    where: { id: draft.draft_id, merchant_id: draft.merchant_id },
    select: {
      order: {
        select: {
          ...(carrier_code === 'GHTK' && { warehouse_id: true }),
          recipient_province_code: true,
          recipient_district_code: true,
          recipient_ward_code: true,
        },
      },
    },
  });
  const codes = {
    province_code: row?.order.recipient_province_code ?? null,
    district_code: row?.order.recipient_district_code ?? null,
    ward_code: row?.order.recipient_ward_code ?? null,
  };
  const destination = await gateAddress(read, tx, carrier_code, codes, at);
  if (!destination.mapped || carrier_code !== 'GHTK') return destination;
  if (!ghtkAddress(destination.ids))
    return { mapped: false, reason: 'NO_EFFECTIVE_VERSION', level: null };

  // Scope to the order warehouse, not a caller-supplied pickup or a platform default.
  const { warehouse_id } = await orderOrigin(tx, draft.merchant_id, {
    warehouse_id: row?.order.warehouse_id ?? null,
    branch_id: null,
  });
  if (!warehouse_id) return pickupMissing;
  const warehouse = await tx.warehouse.findFirst({
    where: { merchant_id: draft.merchant_id, id: warehouse_id },
    select: {
      contact_name: true,
      contact_phone: true,
      address_line: true,
      province_code: true,
      district_code: true,
      ward_code: true,
    },
  });
  if (
    !warehouse ||
    ![warehouse.contact_name, warehouse.contact_phone, warehouse.address_line].every((value) =>
      value.trim()
    )
  )
    return pickupMissing;
  const origin = await gateAddress(read, tx, carrier_code, warehouse, at);
  if (!origin.mapped) return { ...origin, pickupSide: true };
  const mapped = ghtkAddress(origin.ids);
  if (!mapped)
    return { mapped: false, reason: 'NO_EFFECTIVE_VERSION', level: null, pickupSide: true };
  return {
    ...destination,
    pickup: Object.freeze({
      contact_name: warehouse.contact_name,
      contact_phone: warehouse.contact_phone,
      address_line: warehouse.address_line,
      city: mapped.province,
      district: mapped.district,
      ward: mapped.ward,
    }),
  };
}

/**
 * 422 CARRIER_ADDRESS_NOT_MAPPED before anything is written or sent (D10). The one field names
 * the unmapped level, or the whole address when it is unconfirmed or the carrier has no version.
 */
export function addressNotMapped(gate: Refused): never {
  const side = gate.pickupSide ? 'pickup_address' : 'recipient_address';
  const field =
    gate.reason === 'CODE_NOT_MAPPED' && gate.level ? `${side}.${gate.level.toLowerCase()}` : side;
  const code = gate.reason === 'CODE_NOT_MAPPED' ? 'NOT_MAPPED' : gate.reason;
  const unconfirmed = gate.reason === 'NOT_CONFIRMED';
  throw new CanonicalApiException(
    422,
    'CARRIER_ADDRESS_NOT_MAPPED',
    gate.pickupSide
      ? 'Địa chỉ kho lấy hàng chưa được xác nhận hoặc chưa có cấu hình cho hãng, chưa gửi yêu cầu tạo vận đơn'
      : unconfirmed
        ? 'Địa chỉ người nhận chưa được xác nhận theo mã hành chính, chưa gửi yêu cầu tạo vận đơn'
        : 'Hãng vận chuyển chưa có mã cho địa chỉ người nhận, chưa gửi yêu cầu tạo vận đơn',
    false,
    unconfirmed ? 'CONFIRM_ADDRESS' : 'CHOOSE_ANOTHER_ACCOUNT',
    [{ field, code, message: 'Không có mã địa chỉ của hãng cho cấp này' }]
  );
}
