import { MAX_POLLED_EVENTS } from '../tracking-poll/poll-policy';
import { rfc3339 } from '../tracking-poll/rfc3339';
import {
  prepareCall,
  type PollResult,
  type PolledEvent,
  type TrackingSource,
  type PollTarget,
} from '../tracking-poll/tracking-source';
import { WAYBILL } from '../shipment-create/carrier-create-gateway';
import { JtClient, object } from './jt-client';

export function jtTrace(data: unknown, billCode: string): PollResult {
  const invalid = { kind: 'INVALID_RESPONSE' } as const;
  const row = Array.isArray(data) && data.length === 1 ? object(data[0]) : object(data);
  if (
    row.billCode !== billCode ||
    !Array.isArray(row.details) ||
    row.details.length > MAX_POLLED_EVENTS
  )
    return invalid;
  const events: PolledEvent[] = [];
  for (const entry of row.details) {
    const scan = object(entry);
    const raw = scan.scanTypeCode ?? scan.scanType;
    const time = scan.scanTime;
    if (
      (typeof raw !== 'string' && typeof raw !== 'number') ||
      !/^\d{3}$/.test(String(raw)) ||
      typeof time !== 'string'
    )
      return invalid;
    // Unqualified J&T VN timestamps are local (UTC+7).
    const occurred_at = rfc3339(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time) ? time.replace(' ', 'T') + '+07:00' : time
    );
    if (!occurred_at) return invalid;
    events.push({ raw_status: String(raw), occurred_at });
  }
  return { kind: 'EVENTS', events };
}

/** The poller opens credentials and checks TRACKING_POLL before entering its circuit. */
export function withJtTracking(
  ghn: TrackingSource,
  jt: JtClient | null,
  vaultReady: boolean
): TrackingSource {
  if (!jt || !vaultReady) return ghn;
  const prepare = async (target: PollTarget) => {
    if (target.carrier_code !== 'JT') return prepareCall(ghn, target);
    if (!WAYBILL.test(target.tracking_code)) return null;
    const shop = await jt.shop({ ...target, environment: jt.environment }, false, true);
    if (!shop || shop === 'UNSUPPORTED') return null;
    return async (signal: AbortSignal): Promise<PollResult> => {
      const result = await jt.request(
        shop,
        '/logistics/trace',
        { billCodes: target.tracking_code },
        signal
      );
      if (result.kind === 'OK') return jtTrace(result.data, target.tracking_code);
      return { kind: result.kind === 'REJECTED' ? 'REJECTED' : 'UNAVAILABLE' };
    };
  };
  return {
    get carriers(): TrackingSource['carriers'] {
      return jt.configured ? [...ghn.carriers, 'JT'] : ghn.carriers;
    },
    prepare,
    async track(target, signal) {
      const run = await prepare(target);
      return run ? run(signal) : { kind: 'UNAVAILABLE' };
    },
  };
}
