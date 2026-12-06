import type { Prisma } from '@prisma/client';
import type { CarrierCode } from '@shipde/contracts';
import { readLiveCatalogRevision } from '../carrier-catalog/live-revision';
import type { Candidate } from '../serviceability/evaluate';
import { liveInput, type LiveCheck } from './live-reasons';

type Tx = Prisma.TransactionClient;

/** A carrier account row as the recovery read selects it, with what a live check needs. */
export interface LiveAccountRow {
  id: string;
  carrier_code: CarrierCode;
  environment: string | null;
  status: string;
  expires_at: Date | null;
}

/**
 * D10.2 and D10.3, inside the recovery snapshot: the draft's current version, the confirmed codes
 * of the sender warehouse, and the active catalog services of the accounts to ask. Null when the
 * input does not validate or no account is to be asked, so no carrier is called.
 */
export async function readLiveCheck(
  tx: Tx,
  merchant_id: string,
  draft: {
    id: string;
    version: number;
    order: {
      recipient_province_code: string | null;
      recipient_district_code: string | null;
      recipient_ward_code: string | null;
    };
  },
  warehouse_id: string,
  rows: LiveAccountRow[]
): Promise<LiveCheck | null> {
  if (!rows.length) return null;
  const version = await tx.shipmentDraftVersion.findFirst({
    where: { merchant_id, draft_id: draft.id, version: draft.version },
    select: {
      weight_gram: true,
      length_cm: true,
      width_cm: true,
      height_cm: true,
      cod_vnd: true,
    },
  });
  const origin = await tx.warehouse.findFirst({
    where: { id: warehouse_id, merchant_id },
    select: { province_code: true, district_code: true, ward_code: true },
  });
  const { order } = draft;
  const input = liveInput({
    origin,
    destination: {
      province_code: order.recipient_province_code,
      district_code: order.recipient_district_code,
      ward_code: order.recipient_ward_code,
    },
    version,
  });
  if (!input) return null;
  const services = await tx.carrierService.findMany({
    where: {
      catalogRevision: await readLiveCatalogRevision(tx),
      isActive: true,
      carrierCode: { in: [...new Set(rows.map((row) => row.carrier_code))] },
    },
    select: { carrierCode: true, code: true, serviceType: true, evidenceLevel: true },
    orderBy: [{ code: 'asc' }],
  });
  const candidates: Candidate[] = rows.flatMap((row) =>
    services
      .filter((s) => s.carrierCode === row.carrier_code)
      .map((s) => ({
        account: {
          id: row.id,
          carrier_code: row.carrier_code,
          environment: row.environment ?? '',
          status: row.status,
          expires_at: row.expires_at,
        },
        service: { code: s.code, service_type: s.serviceType, evidence_level: s.evidenceLevel },
      }))
  );
  return { input, candidates };
}
