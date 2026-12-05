import type { Prisma } from '@prisma/client';
import { coversDay, localDate } from './claim-deadline';

/** FEAT-CLP-01 D3 trigger events: the closed set a policy version counts from. */
export type TriggerEvent = 'PICKED_UP' | 'DELIVERED' | 'RETURN_RECEIVED' | 'STATEMENT_RECEIVED';
/** Which kind of record the instant was read from (D10). */
export type TriggerSource = 'SHIPMENT_EVENT' | 'RETURN_RECORD' | 'STATEMENT_IMPORT';
export type RecordedTrigger = { at: Date; source: TriggerSource };

type TriggerRow = {
  picked_up: Date | null;
  delivered: Date | null;
  return_received: Date | null;
  statement_received: Date | null;
};

/**
 * D10: when each trigger event happened, from the shop's own records, all in one statement of the
 * caller's transaction. The shipment is pinned to the shop; its events hang off it; the return
 * record and statement imports carry the shop themselves. PICKED_UP is the first IN_TRANSIT event
 * (the pickup milestone FEAT-AUD-06 D5 uses); a statement counts once a non-ERROR line of an import
 * of the shipment's carrier account names its waybill (STAGED or BLOCKED: the file was received).
 */
export async function readTriggers(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  shipment_id: string
): Promise<Map<TriggerEvent, RecordedTrigger>> {
  const rows = await tx.$queryRaw<TriggerRow[]>`
    SELECT
      (SELECT min(e.occurred_at) FROM shipment_events e
        WHERE e.shipment_id = s.id AND e.normalized_status = 'IN_TRANSIT') AS picked_up,
      (SELECT min(e.occurred_at) FROM shipment_events e
        WHERE e.shipment_id = s.id AND e.normalized_status = 'DELIVERED') AS delivered,
      (SELECT r.received_at FROM return_records r
        WHERE r.shipment_id = s.id AND r.merchant_id = s.merchant_id) AS return_received,
      (SELECT min(i.created_at) FROM carrier_statement_imports i
        JOIN carrier_statement_import_lines l
          ON l.import_id = i.id AND l.merchant_id = i.merchant_id
        WHERE i.merchant_id = s.merchant_id AND i.carrier_account_id = s.carrier_account_id
          AND l.waybill = s.tracking_code AND l.status <> 'ERROR') AS statement_received
    FROM shipments s
    WHERE s.id = ${shipment_id}::uuid AND s.merchant_id = ${merchant_id}::uuid
  `;
  return triggerMap(rows[0]);
}

/** The recorded instants by event; an event without a record is absent. */
export function triggerMap(row: TriggerRow | undefined): Map<TriggerEvent, RecordedTrigger> {
  const found = new Map<TriggerEvent, RecordedTrigger>();
  const put = (event: TriggerEvent, at: Date | null | undefined, source: TriggerSource) => {
    if (at) found.set(event, { at, source });
  };
  put('PICKED_UP', row?.picked_up, 'SHIPMENT_EVENT');
  put('DELIVERED', row?.delivered, 'SHIPMENT_EVENT');
  put('RETURN_RECEIVED', row?.return_received, 'RETURN_RECORD');
  put('STATEMENT_RECEIVED', row?.statement_received, 'STATEMENT_IMPORT');
  return found;
}

type Version = { trigger_event: string; effective_from: Date; effective_to: Date | null };

export type VersionChoice<P> =
  | { kind: 'NOT_RECORDED' }
  | { kind: 'NOT_COVERED' }
  | { kind: 'AMBIGUOUS' }
  | { kind: 'ONE'; policy: P; trigger: RecordedTrigger };

/**
 * D11: each approved version counts from its own event. It qualifies when that event is recorded
 * and its inclusive range holds the local day of that instant. The deadline is never guessed.
 */
export function chooseVersion<P extends Version>(
  versions: readonly P[],
  triggers: ReadonlyMap<TriggerEvent, RecordedTrigger>
): VersionChoice<P> {
  const recorded = versions.flatMap((policy) => {
    const trigger = triggers.get(policy.trigger_event as TriggerEvent);
    return trigger ? [{ policy, trigger }] : [];
  });
  if (recorded.length === 0) return { kind: 'NOT_RECORDED' };
  const covering = recorded.filter(({ policy, trigger }) =>
    coversDay(policy, localDate(trigger.at))
  );
  if (covering.length === 0) return { kind: 'NOT_COVERED' };
  if (covering.length > 1) return { kind: 'AMBIGUOUS' };
  return { kind: 'ONE', ...covering[0] };
}
