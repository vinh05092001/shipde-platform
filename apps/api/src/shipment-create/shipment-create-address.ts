import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  type AddressGate,
  type CarrierAddressReader,
  gateAddress,
} from '../carrier-address-mapping/carrier-address-gate';

type Refused = Extract<AddressGate, { mapped: false }>;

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
): Promise<AddressGate> {
  const row = await tx.shipmentDraft.findFirst({
    where: { id: draft.draft_id, merchant_id: draft.merchant_id },
    select: {
      order: {
        select: {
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
  return gateAddress(read, tx, carrier_code, codes, at);
}

/**
 * 422 CARRIER_ADDRESS_NOT_MAPPED before anything is written or sent (D10). The one field names
 * the unmapped level, or the whole address when it is unconfirmed or the carrier has no version.
 */
export function addressNotMapped(gate: Refused): never {
  const field =
    gate.reason === 'CODE_NOT_MAPPED' && gate.level
      ? `recipient_address.${gate.level.toLowerCase()}`
      : 'recipient_address';
  const code = gate.reason === 'CODE_NOT_MAPPED' ? 'NOT_MAPPED' : gate.reason;
  const unconfirmed = gate.reason === 'NOT_CONFIRMED';
  throw new CanonicalApiException(
    422,
    'CARRIER_ADDRESS_NOT_MAPPED',
    unconfirmed
      ? 'Địa chỉ người nhận chưa được xác nhận theo mã hành chính, chưa gửi yêu cầu tạo vận đơn'
      : 'Hãng vận chuyển chưa có mã cho địa chỉ người nhận, chưa gửi yêu cầu tạo vận đơn',
    false,
    unconfirmed ? 'CONFIRM_ADDRESS' : 'CHOOSE_ANOTHER_ACCOUNT',
    [{ field, code, message: 'Không có mã địa chỉ của hãng cho cấp này' }]
  );
}
