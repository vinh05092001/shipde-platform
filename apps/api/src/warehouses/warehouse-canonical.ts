import {
  activeReference,
  canonicalView,
  parseCanonicalChoice,
  resolveCanonical,
  type CanonicalChoice,
  type CanonicalCodes,
} from '../addresses/canonical-address';
import type { Prisma } from '@prisma/client';
import type { ReferenceHolder, ReferenceWriter } from '../addresses/reference-store';

/** Request and response field of the confirmed pickup address (FEAT-ADR-01 D12.2). */
export const WAREHOUSE_CANONICAL_FIELD = 'canonical_address';

type Store = ReferenceHolder;
type PickupText = { city?: unknown; district?: unknown; ward?: unknown };
export type StoredPickup = { city: string; district: string; ward: string | null };
type LockedPickup = StoredPickup & {
  status: string;
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
  location_source: 'OWNER_PIN' | null;
  location_pinned_at: Date | null;
};
type StoredCodes = {
  address_reference: string | null;
  province_code: string | null;
  district_code: string | null;
  ward_code: string | null;
};

export function warehouseCanonicalChoice(dto: { canonical_address?: unknown }) {
  return parseCanonicalChoice(dto.canonical_address, WAREHOUSE_CANONICAL_FIELD, true);
}

function columns(codes: CanonicalCodes): StoredCodes {
  return {
    address_reference: codes.reference_version,
    province_code: codes.province_code,
    district_code: codes.district_code,
    ward_code: codes.ward_code,
  };
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

async function resolve(
  store: Store,
  pickup: StoredPickup,
  choice: CanonicalChoice | null,
  tx: ReferenceWriter
) {
  const codes = resolveCanonical(
    { province: pickup.city, district: pickup.district, ward: pickup.ward },
    choice,
    await activeReference(store, tx),
    WAREHOUSE_CANONICAL_FIELD
  );
  return columns(codes);
}

/**
 * Codes for a new warehouse; the DTO was validated, so city and district are non-blank text. `tx`
 * is the creating transaction, after it took the merchant lock (D12.2).
 */
export function warehouseCodesOnCreate(
  store: Store,
  dto: PickupText,
  choice: CanonicalChoice | null,
  tx: ReferenceWriter
): Promise<StoredCodes> {
  const pickup = {
    city: text(dto.city),
    district: text(dto.district),
    ward: text(dto.ward) || null,
  };
  return resolve(store, pickup, choice, tx);
}

/**
 * Codes after an update, or null to keep the stored ones. The address is matched again only when a
 * choice is sent or the city, district or ward text really changes, so saving other fields never
 * asks to confirm again. Changed text always rewrites all four columns, so old codes never outlive
 * the text they described. `existing` must be the row as locked by `lockPickup` in the writing
 * transaction `db`, so a concurrent text change can never leave codes for another address.
 */
export async function warehouseCodesOnUpdate(
  store: Store,
  dto: PickupText,
  existing: StoredPickup,
  choice: CanonicalChoice | null,
  tx: ReferenceWriter
): Promise<StoredCodes | null> {
  const pickup = {
    city: dto.city === undefined ? existing.city : text(dto.city),
    district: dto.district === undefined ? existing.district : text(dto.district),
    ward: dto.ward === undefined ? existing.ward : text(dto.ward) || null,
  };
  const changed =
    pickup.city !== existing.city ||
    pickup.district !== existing.district ||
    pickup.ward !== existing.ward;
  if (!choice && !changed) return null;
  return resolve(store, pickup, choice, tx);
}

/**
 * Per-merchant transaction lock taken FIRST by every warehouse write (create, PATCH, set default,
 * deactivate), before any warehouse row lock. One lock order for all paths means a PATCH that sets
 * is_default and POST /:id/default can no longer lock the target and the old default in opposite
 * orders and deadlock. Prisma runs READ COMMITTED, so each statement after the wait sees the rows
 * committed by the transaction that held the lock (counts, the current default, the pickup text).
 */
export async function lockMerchantWarehouses(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  merchantId: string
): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 AS locked
    FROM pg_advisory_xact_lock(hashtextextended(${`warehouse-default:${merchantId}`}, 0))`;
}

/**
 * Locks the warehouse row for the rest of the transaction and returns its current pickup text
 * (FEAT-ADR-01 D12.2). Under READ COMMITTED the locking read sees the latest committed text, so
 * codes resolved from it describe exactly the text the update leaves behind. Null when the row is
 * gone.
 */
export async function lockPickup(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  id: string,
  merchantId: string
): Promise<LockedPickup | null> {
  const rows = await tx.$queryRaw<LockedPickup[]>`
    SELECT city, district, ward, status, latitude, longitude, location_source, location_pinned_at
    FROM warehouses
    WHERE id = ${id}::uuid AND merchant_id = ${merchantId}::uuid
    FOR UPDATE`;
  return rows[0] ?? null;
}

export function warehouseCanonicalView(row: Partial<StoredCodes>): CanonicalChoice | null {
  return canonicalView({
    reference_version: row.address_reference ?? null,
    province_code: row.province_code ?? null,
    district_code: row.district_code ?? null,
    ward_code: row.ward_code ?? null,
  });
}
