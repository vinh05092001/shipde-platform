import { createHash } from 'node:crypto';
import type { ReturnCustodyEvent as Row } from '@prisma/client';
import type { ReturnCustodyEvent } from '@shipde/contracts';

/** The fields one event seals; `prev_hash` links it to the event before it in the same chain. */
export type SealInput = Pick<
  Row,
  | 'merchant_id'
  | 'return_record_id'
  | 'seq'
  | 'event_type'
  | 'actor_user_id'
  | 'from_user_id'
  | 'to_user_id'
  | 'occurred_at'
  | 'prev_hash'
>;

/**
 * D4: SHA-256 over a versioned JSON array of the sealed fields, in a fixed order, so any later change
 * to a stored event (or a removed or reordered event) no longer matches its hash or its successor.
 */
export function sealEvent(e: SealInput): string {
  const fields = [
    'ret-custody-v1',
    e.merchant_id,
    e.return_record_id,
    e.seq,
    e.event_type,
    e.actor_user_id,
    e.from_user_id,
    e.to_user_id,
    e.occurred_at.toISOString(),
    e.prev_hash,
  ];
  return createHash('sha256').update(JSON.stringify(fields), 'utf8').digest('hex');
}

/** The next event of a chain whose newest event is `head` (null for an empty chain). */
export function nextEvent(
  head: Pick<Row, 'seq' | 'event_hash'> | null,
  e: Omit<SealInput, 'seq' | 'prev_hash'>
): SealInput & { event_hash: string } {
  const sealed = { ...e, seq: (head?.seq ?? 0) + 1, prev_hash: head?.event_hash ?? null };
  return { ...sealed, event_hash: sealEvent(sealed) };
}

/**
 * Checks one page of a chain, newest first. `before` is the event just older than the page (null
 * when the page reaches seq 1). Every event must match its own seal, carry consecutive numbers and
 * name the hash of the event before it.
 */
export function pageIntact(page: Row[], before: Row | null): boolean {
  return page.every((event, i) => {
    const older = i + 1 < page.length ? page[i + 1] : before;
    if (event.event_hash !== sealEvent(event)) return false;
    if (older === null) return event.seq === 1 && event.prev_hash === null;
    return event.seq === older.seq + 1 && event.prev_hash === older.event_hash;
  });
}

export function eventView(e: Row): ReturnCustodyEvent {
  return {
    seq: e.seq,
    event_type: e.event_type as ReturnCustodyEvent['event_type'],
    actor_user_id: e.actor_user_id,
    from_user_id: e.from_user_id,
    to_user_id: e.to_user_id,
    occurred_at: e.occurred_at.toISOString(),
    prev_hash: e.prev_hash,
    event_hash: e.event_hash,
  };
}
