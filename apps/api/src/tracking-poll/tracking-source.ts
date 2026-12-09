import type { CarrierCodeEnum } from '@prisma/client';

export const TRACKING_SOURCE = Symbol('carrier tracking source');

/**
 * One scan as the carrier adapter reports it (CARRIER-ADAPTER `trackShipment`): the raw status and
 * its time only. A3 (D18): the FEAT-TRK-03 version in force at `occurred_at` maps it, not the adapter.
 */
export interface PolledEvent {
  raw_status: string;
  occurred_at: Date;
}

/** What the carrier answered, without its body: no token, address or recipient data leaves here. */
export type PollResult =
  | { kind: 'EVENTS'; events: PolledEvent[] }
  | { kind: 'UNAVAILABLE'; serverError?: true }
  | { kind: 'NOT_FOUND' | 'REJECTED' | 'RATE_LIMITED' | 'INVALID_RESPONSE' };

/** Plain, frozen data handed to the adapter (it never sees a Prisma row). */
export interface PollTarget {
  readonly merchant_id: string;
  readonly carrier_account_id: string;
  readonly carrier_code: CarrierCodeEnum;
  readonly tracking_code: string;
}

/** A2 (D9): one carrier call whose account, credential and capability were already checked. */
export type PreparedTrack = (signal: AbortSignal) => Promise<PollResult>;

export interface TrackingSource {
  /** Carriers this source can poll; shipments of any other carrier are never scheduled. */
  readonly carriers: readonly CarrierCodeEnum[];
  /**
   * A2 (D9): the work before a carrier call (account, credential, capability), run outside the
   * circuit with no network access. null means no call may be sent now: the shipment is deferred
   * without a circuit failure or a health record. A source without it is called through `track`.
   */
  prepare?(target: PollTarget): Promise<PreparedTrack | null>;
  /** Full event history the carrier holds for the waybill (backfill and reconciliation). */
  track(target: PollTarget, signal: AbortSignal): Promise<PollResult>;
}

/** The call to make for one target, or null when the source refuses before any call (D9). */
export function prepareCall(source: TrackingSource, target: PollTarget) {
  if (source.prepare) return source.prepare(target);
  return Promise.resolve<PreparedTrack>((signal) => source.track(target, signal));
}

/**
 * D3: the binding when no carrier adapter is configured (A2 D12: no GHN endpoint or vault key).
 * It polls no carrier, so the scheduler claims nothing and makes no call.
 */
export class NoTrackingSource implements TrackingSource {
  readonly carriers: readonly CarrierCodeEnum[] = [];

  track(): Promise<PollResult> {
    return Promise.resolve({ kind: 'UNAVAILABLE' });
  }
}
