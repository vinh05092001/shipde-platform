import {
  activeReference,
  canonicalView,
  parseCanonicalChoice,
  resolveCanonical,
  type CanonicalChoice,
  type CanonicalCodes,
} from '../addresses/canonical-address';
import type { ReferenceSet } from '../addresses/reference-store';

/** Request and response field of the confirmed pickup address (FEAT-ADR-01 D12.2). */
export const WAREHOUSE_CANONICAL_FIELD = 'canonical_address';

type Store = { active(): Promise<ReferenceSet> };
type PickupText = { city?: unknown; district?: unknown; ward?: unknown };
type StoredPickup = { city: string; district: string; ward: string | null };
type StoredCodes = {
  address_reference: string | null;
  province_code: string | null;
  district_code: string | null;
  ward_code: string | null;
};

export function warehouseCanonicalChoice(dto: { canonical_address?: unknown }) {
  return parseCanonicalChoice(dto.canonical_address, WAREHOUSE_CANONICAL_FIELD);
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

async function resolve(store: Store, pickup: StoredPickup, choice: CanonicalChoice | null) {
  const codes = resolveCanonical(
    { province: pickup.city, district: pickup.district, ward: pickup.ward },
    choice,
    await activeReference(store),
    WAREHOUSE_CANONICAL_FIELD
  );
  return columns(codes);
}

/** Codes for a new warehouse; the DTO was validated, so city and district are non-blank text. */
export function warehouseCodesOnCreate(
  store: Store,
  dto: PickupText,
  choice: CanonicalChoice | null
): Promise<StoredCodes> {
  const pickup = {
    city: text(dto.city),
    district: text(dto.district),
    ward: text(dto.ward) || null,
  };
  return resolve(store, pickup, choice);
}

/**
 * Codes after an update, or null to keep the stored ones. The address is matched again only when a
 * choice is sent or the city, district or ward text really changes, so saving other fields never
 * asks to confirm again. Changed text always rewrites all four columns, so old codes never outlive
 * the text they described.
 */
export async function warehouseCodesOnUpdate(
  store: Store,
  dto: PickupText,
  existing: StoredPickup,
  choice: CanonicalChoice | null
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
  return resolve(store, pickup, choice);
}

export function warehouseCanonicalView(row: Partial<StoredCodes>): CanonicalChoice | null {
  return canonicalView({
    reference_version: row.address_reference ?? null,
    province_code: row.province_code ?? null,
    district_code: row.district_code ?? null,
    ward_code: row.ward_code ?? null,
  });
}
