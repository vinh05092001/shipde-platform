import type { Prisma } from '@prisma/client';
import type { CarrierAddressResolution, CarrierCode } from '@shipde/contracts';
import { readResolution } from './carrier-address-mapping.service';
import type { AddressLevel, ResolveQuery } from './resolve-query';

/** Reads one resolution on the caller's transaction; `readResolution` in production (D10). */
export type CarrierAddressReader = (
  tx: Prisma.TransactionClient,
  query: ResolveQuery
) => Promise<CarrierAddressResolution>;

export const CARRIER_ADDRESS_READER = Symbol('CARRIER_ADDRESS_READER');
export const defaultCarrierAddressReader: CarrierAddressReader = readResolution;

/** Canonical codes of a confirmed address; a null province means nothing was confirmed. */
export interface CanonicalAddressCodes {
  province_code: string | null;
  district_code: string | null;
  ward_code: string | null;
}

/** What a carrier request may carry: identifiers of one mapping version, never canonical codes. */
export interface CarrierAddressIds {
  mapping_version: string;
  province: string;
  district: string | null;
  ward: string | null;
}

export type AddressRefusal = 'NOT_CONFIRMED' | 'NO_EFFECTIVE_VERSION' | 'CODE_NOT_MAPPED';

export type AddressGate =
  | { mapped: true; ids: CarrierAddressIds }
  | { mapped: false; reason: AddressRefusal; level: AddressLevel | null };

/**
 * Resolves a confirmed canonical address to the carrier's identifiers before any carrier call
 * (D10). Only a MAPPED resolution passes, with exactly the identifiers it holds; NOT_MAPPED keeps
 * its reason and first unmapped level, and an unconfirmed address is never looked up.
 */
export async function gateAddress(
  read: CarrierAddressReader,
  tx: Prisma.TransactionClient,
  carrierCode: string,
  codes: CanonicalAddressCodes,
  at: Date
): Promise<AddressGate> {
  if (!codes.province_code) return { mapped: false, reason: 'NOT_CONFIRMED', level: null };
  const resolution = await read(tx, {
    carrierCode: carrierCode as CarrierCode,
    province: codes.province_code,
    district: codes.district_code,
    ward: codes.ward_code,
    at,
  });
  const province = resolution.province.carrier_identifier;
  if (resolution.status !== 'MAPPED' || !resolution.mapping_version || !province) {
    // Without an effective version the level says nothing (A1 reports PROVINCE); only a code the
    // version lacks names its level.
    if (resolution.reason === 'CODE_NOT_MAPPED' && resolution.unmapped_level)
      return { mapped: false, reason: 'CODE_NOT_MAPPED', level: resolution.unmapped_level };
    return { mapped: false, reason: 'NO_EFFECTIVE_VERSION', level: null };
  }
  return {
    mapped: true,
    ids: Object.freeze({
      mapping_version: resolution.mapping_version,
      province,
      district: resolution.district?.carrier_identifier ?? null,
      ward: resolution.ward?.carrier_identifier ?? null,
    }),
  };
}
