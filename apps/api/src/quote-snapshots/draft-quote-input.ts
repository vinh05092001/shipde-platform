import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { orderOrigin } from '../orders/order-scope';
import { liveQuoteInput } from '../quotes/quote-input';
import { sha256Hex } from './quote-evidence';

export interface DraftRef {
  draft_id: string;
  version: number;
}

// Warehouse text can be an alias shared by several units. Use the exact units the operator
// confirmed, from that reference release, for GHN's name-based create operation.
async function pickupNames(
  tx: Prisma.TransactionClient,
  reference: string | null,
  street: string,
  origin: ReturnType<typeof liveQuoteInput>['origin']
) {
  if (!reference) return undefined;
  const { province_code, district_code, ward_code } = origin;
  const units = await tx.addressReferenceUnit.findMany({
    where: {
      version: { label: reference },
      code: { in: [province_code, ward_code, ...(district_code ? [district_code] : [])] },
    },
    select: { code: true, level: true, parent_code: true, unit_type: true, name: true },
  });
  const province = units.find((u) => u.code === province_code && u.level === 'PROVINCE');
  const district = units.find((u) => u.code === district_code && u.level === 'DISTRICT');
  const ward = units.find((u) => u.code === ward_code && u.level === 'WARD');
  if (
    !province ||
    !ward ||
    ward.parent_code !== (district_code ?? province_code) ||
    (district_code && district?.parent_code !== province_code)
  )
    return undefined;
  return {
    from_address: street,
    from_province_name: province.name,
    from_ward_name: `${ward.unit_type} ${ward.name}`,
    ...(district && { from_district_name: `${district.unit_type} ${district.name}` }),
  };
}

export async function draftQuoteInput(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  order_id: string,
  ref: DraftRef
) {
  const row = await tx.shipmentDraftVersion.findFirst({
    where: { merchant_id, ...ref, draft: { order_id, version: ref.version } },
    include: {
      draft: {
        select: {
          status: true,
          order: {
            select: {
              branch_id: true,
              warehouse_id: true,
              recipient_province_code: true,
              recipient_district_code: true,
              recipient_ward_code: true,
              recipient_address: true,
            },
          },
        },
      },
    },
  });
  if (!row)
    throw new CanonicalApiException(
      409,
      'VERSION_CONFLICT',
      'Bản nháp đã thay đổi. Hãy tải lại bản nháp.'
    );
  const order = row.draft.order;
  const { warehouse_id } = await orderOrigin(tx, merchant_id, order);
  const warehouse =
    warehouse_id &&
    (await tx.warehouse.findFirst({
      where: { merchant_id, id: warehouse_id },
      select: {
        province_code: true,
        district_code: true,
        ward_code: true,
        address_line: true,
        address_reference: true,
      },
    }));
  if (
    !warehouse ||
    !warehouse.province_code ||
    !warehouse.ward_code ||
    !order.recipient_province_code ||
    !order.recipient_ward_code
  )
    throw new CanonicalApiException(
      422,
      'QUOTE_UNAVAILABLE',
      'Chưa xác minh địa chỉ kho gửi hoặc địa chỉ nhận. Hãy kiểm tra lại địa chỉ.'
    );
  const request = liveQuoteInput({
    origin: {
      province_code: warehouse.province_code,
      district_code: warehouse.district_code,
      ward_code: warehouse.ward_code,
      ...(!warehouse.district_code && { street_line: warehouse.address_line }),
    },
    destination: {
      province_code: order.recipient_province_code,
      district_code: order.recipient_district_code,
      ward_code: order.recipient_ward_code,
      ...(!order.recipient_district_code && { street_line: order.recipient_address }),
    },
    parcel: {
      weight_gram: row.weight_gram,
      length_cm: row.length_cm ?? undefined,
      width_cm: row.width_cm ?? undefined,
      height_cm: row.height_cm ?? undefined,
      declared_value_vnd: Number(row.declared_value_vnd),
    },
    cod_amount_vnd: Number(row.cod_vnd),
  });
  const pickup = await pickupNames(
    tx,
    warehouse.address_reference,
    warehouse.address_line,
    request.origin
  );
  const inputs = [ref.draft_id, ref.version, warehouse_id, request];
  return {
    status: row.draft.status,
    request,
    pickup,
    hash: sha256Hex(JSON.stringify([...inputs, pickup])),
    legacyHash: sha256Hex(JSON.stringify(inputs)),
  };
}

export async function selectedQuoteValid(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  order_id: string,
  draft_id: string,
  input: { version: number; quote_snapshot_id?: string },
  carrier_account_id: string,
  checkExpiry = true
) {
  if (!input.quote_snapshot_id) return false;
  let draft;
  try {
    draft = await draftQuoteInput(tx, merchant_id, order_id, { draft_id, version: input.version });
  } catch (error) {
    if (error instanceof CanonicalApiException) return false;
    throw error;
  }
  return !!(await tx.quoteSnapshot.findFirst({
    where: {
      id: input.quote_snapshot_id,
      merchant_id,
      order_id,
      carrier_account_id,
      // Older confirmed quotes lack the named pickup. Let the gateway record the unsent
      // route refusal, including on a reconciled attempt after an upgrade.
      draft_input_sha256: { in: [draft.hash, draft.legacyHash] },
      ...(checkExpiry && { expires_at: { gt: new Date() } }),
    },
    select: { id: true },
  }));
}
