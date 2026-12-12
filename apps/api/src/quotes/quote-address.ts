import type { Prisma } from '@prisma/client';
import {
  type AddressGate,
  type CarrierAddressIds,
  type CarrierAddressReader,
  gateAddress,
} from '../carrier-address-mapping/carrier-address-gate';
import type { GhnPickupAddress } from '../ghn/ghn-quoted-pickup';
import type { QuoteAccount } from './carrier-quote-client';
import type { AccountQuoteResult } from './quote-fanout';
import type { LiveQuoteRequest } from './quote-input';

/** The carrier's identifiers for both ends of one quote request (FEAT-ADR-02 D10). */
export interface QuoteAddressIds {
  origin: CarrierAddressIds;
  destination: CarrierAddressIds;
  /** GHN only: canonical full or approximate two-tier address text from the same read snapshot. */
  ghnAddressV2?: { origin?: string; destination?: string };
  ghnPickup?: GhnPickupAddress;
}

export interface QuotePickupSource {
  address_reference: string | null;
  address_line: string;
}

/** Why a carrier is not asked: the availability and reason its accounts answer with. */
export type QuoteAddressRefusal = Pick<AccountQuoteResult, 'availability' | 'reason_code'>;

export type QuoteAddress = { ids: QuoteAddressIds } | { refusal: QuoteAddressRefusal };

/**
 * A missing version is a deployment gap, like a missing adapter: UNKNOWN_ERROR, never UNSUPPORTED
 * (BR-AVL-02). A code the effective version does not map is a definite answer for this address:
 * UNSUPPORTED, naming the end and the first unmapped level.
 */
export function quoteRefusal(
  side: 'ORIGIN' | 'DESTINATION',
  gate: Extract<AddressGate, { mapped: false }>
): QuoteAddressRefusal {
  if (gate.reason === 'NO_EFFECTIVE_VERSION')
    return { availability: 'UNKNOWN_ERROR', reason_code: 'ADDRESS_MAPPING_UNAVAILABLE' } as const;
  const what =
    gate.reason === 'CODE_NOT_MAPPED' && gate.level ? `${gate.level}_NOT_MAPPED` : 'NOT_CONFIRMED';
  return { availability: 'UNSUPPORTED', reason_code: `${side}_${what}` } as const;
}

const quoteSides = ['origin', 'destination'] as const;

/** Look up only the needed official units, never a name from another version or user input. */
async function ghnAddressV2(
  tx: Prisma.TransactionClient,
  request: LiveQuoteRequest,
  pickupSource?: QuotePickupSource
): Promise<Pick<QuoteAddressIds, 'ghnAddressV2' | 'ghnPickup'> | null> {
  const sides = quoteSides.filter((side) => request[side].district_code === null);
  if (!sides.length) return {};
  const version = await tx.addressReferenceVersion.findFirst({
    where: { status: 'ACTIVE' },
    select: { id: true },
  });
  if (!version) return null;
  const codes = [
    ...new Set(
      sides.flatMap((side) => {
        const { province_code, ward_code } = request[side];
        return [province_code, ward_code];
      })
    ),
  ];
  const units = await tx.addressReferenceUnit.findMany({
    where: { version_id: version.id, code: { in: codes } },
    select: { code: true, level: true, name: true, unit_type: true, parent_code: true },
  });
  const byCode = new Map(units.map((unit) => [unit.code, unit]));
  const full: NonNullable<QuoteAddressIds['ghnAddressV2']> = {};
  let pickup: GhnPickupAddress | undefined;
  for (const side of sides) {
    const a = request[side];
    const province = byCode.get(a.province_code);
    const ward = byCode.get(a.ward_code);
    if (
      province?.level !== 'PROVINCE' ||
      ward?.level !== 'WARD' ||
      ward.parent_code !== province.code ||
      !province.name.trim() ||
      !ward.name.trim() ||
      !ward.unit_type.trim()
    )
      return null;
    const wardName = `${ward.unit_type} ${ward.name}`;
    full[side] = [a.street_line, wardName, province.name].filter(Boolean).join(', ');
    if (side === 'origin' && pickupSource && a.street_line)
      pickup = {
        from_address: a.street_line,
        from_ward_name: wardName,
        from_province_name: province.name,
      };
  }
  return { ghnAddressV2: full, ...(pickup && { ghnPickup: pickup }) };
}

/** Legacy GHN fees use district and ward identifiers. Supply the names from the confirmed release. */
async function legacyPickup(
  tx: Prisma.TransactionClient,
  { province_code, district_code, ward_code }: LiveQuoteRequest['origin'],
  source: QuotePickupSource
): Promise<GhnPickupAddress | undefined> {
  if (!district_code || !source.address_reference) return undefined;
  const units = await tx.addressReferenceUnit.findMany({
    where: {
      version: { label: source.address_reference },
      code: { in: [province_code, district_code, ward_code] },
    },
    select: { code: true, level: true, parent_code: true, unit_type: true, name: true },
  });
  const province = units.find((u) => u.code === province_code && u.level === 'PROVINCE');
  const district = units.find((u) => u.code === district_code && u.level === 'DISTRICT');
  const ward = units.find((u) => u.code === ward_code && u.level === 'WARD');
  if (!province || district?.parent_code !== province_code || ward?.parent_code !== district_code)
    return undefined;
  return {
    from_address: source.address_line,
    from_province_name: province.name,
    from_ward_name: `${ward.unit_type} ${ward.name}`,
    from_district_name: `${district.unit_type} ${district.name}`,
  };
}

/**
 * Resolves origin and destination once per carrier of the eligible accounts, at the request's
 * receipt instant, on the eligibility transaction (D10). The destination is read only when the
 * origin passed, so the reason names the first end that failed.
 */
export async function quoteAddresses(
  read: CarrierAddressReader,
  tx: Prisma.TransactionClient,
  accounts: readonly QuoteAccount[],
  request: LiveQuoteRequest,
  at: Date,
  pickupSource?: QuotePickupSource
): Promise<Map<string, QuoteAddress>> {
  const byCarrier = new Map<string, QuoteAddress>();
  for (const carrier of new Set(accounts.map((a) => a.carrier_code))) {
    const origin = await gateAddress(read, tx, carrier, request.origin, at);
    if (!origin.mapped) {
      byCarrier.set(carrier, { refusal: quoteRefusal('ORIGIN', origin) });
      continue;
    }
    const destination = await gateAddress(read, tx, carrier, request.destination, at);
    if (!destination.mapped) {
      byCarrier.set(carrier, { refusal: quoteRefusal('DESTINATION', destination) });
      continue;
    }
    const names = carrier === 'GHN' ? await ghnAddressV2(tx, request, pickupSource) : {};
    if (names === null) {
      byCarrier.set(carrier, {
        refusal: { availability: 'UNKNOWN_ERROR', reason_code: 'ADDRESS_MAPPING_UNAVAILABLE' },
      });
      continue;
    }
    const pickup =
      carrier === 'GHN' && pickupSource && (await legacyPickup(tx, request.origin, pickupSource));
    byCarrier.set(carrier, {
      ids: {
        origin: origin.ids,
        destination: destination.ids,
        ...names,
        ...(pickup && { ghnPickup: pickup }),
      },
    });
  }
  return byCarrier;
}
