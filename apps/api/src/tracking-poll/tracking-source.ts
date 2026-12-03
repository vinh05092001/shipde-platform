import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';

export const TRACKING_SOURCE = Symbol('carrier tracking source');

/**
 * One scan as the carrier adapter reports it (CARRIER-ADAPTER `trackShipment`). The adapter owns
 * status mapping: `status` is its canonical status, or null when it does not know the raw status.
 */
export interface PolledEvent {
  raw_status: string;
  status: ShipmentStatusEnum | null;
  occurred_at: Date;
}

/** What the carrier answered, without its body: no token, address or recipient data leaves here. */
export type PollResult =
  | { kind: 'EVENTS'; events: PolledEvent[] }
  | { kind: 'NOT_FOUND' | 'REJECTED' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'INVALID_RESPONSE' };

/** Plain, frozen data handed to the adapter (it never sees a Prisma row). */
export interface PollTarget {
  readonly merchant_id: string;
  readonly carrier_account_id: string;
  readonly carrier_code: CarrierCodeEnum;
  readonly tracking_code: string;
}

export interface TrackingSource {
  /** Carriers this source can poll; shipments of any other carrier are never scheduled. */
  readonly carriers: readonly CarrierCodeEnum[];
  /** Full event history the carrier holds for the waybill (backfill and reconciliation). */
  track(target: PollTarget, signal: AbortSignal): Promise<PollResult>;
}

/**
 * D3: the default until a carrier adapter is wired (Slice A2). It polls no carrier, so the
 * scheduler claims nothing and makes no call.
 */
export class NoTrackingSource implements TrackingSource {
  readonly carriers: readonly CarrierCodeEnum[] = [];

  track(): Promise<PollResult> {
    return Promise.resolve({ kind: 'UNAVAILABLE' });
  }
}
