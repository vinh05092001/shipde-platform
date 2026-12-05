import { isTimestamp } from '@/features/tracking/timestamp';
import { call, failureOf, hasKeys, IssueError, isUuid, metaOf } from './issue-cases-api';

/** The RET-02 waybill rule the API applies (D18): visible ASCII, no spaces, 1..128. */
const WAYBILL = /^[\x21-\x7E]{1,128}$/;
export const isWaybillInput = (value: string) => WAYBILL.test(value);

export interface FoundReturn {
  returnId: string;
  waybill: string;
  /** False when the warehouse has not received the return yet: no case can open (D20). */
  received: boolean;
  correlationId: string;
}

/**
 * `ReturnIssueLookupResponse` for the waybill that was sent (D19): closed objects, a UUID id, the
 * same waybill as the server stores it (upper-case) and a timestamp or null. Else off-contract.
 */
export function decodeLookup(body: unknown, waybill: string): FoundReturn | null {
  if (!hasKeys(body, ['success', 'data', 'meta']) || body.success !== true) return null;
  const correlationId = metaOf(body);
  const d = body.data;
  if (!correlationId || !hasKeys(d, ['return_id', 'waybill', 'received_at'])) return null;
  const valid =
    isUuid(d.return_id) &&
    d.waybill === waybill.toUpperCase() &&
    (d.received_at === null || isTimestamp(d.received_at));
  if (!valid) return null;
  return {
    returnId: d.return_id as string,
    waybill: d.waybill as string,
    received: d.received_at !== null,
    correlationId,
  };
}

/** GET /returns/issue-lookup?waybill= (lookupReturnForIssue, FEAT-RET-06 B2). */
export async function lookupReturn(
  token: string,
  waybill: string,
  signal: AbortSignal
): Promise<FoundReturn> {
  const path = `/returns/issue-lookup?waybill=${encodeURIComponent(waybill)}`;
  const { status, body, correlationId } = await call(token, path, signal);
  if (status !== 200) throw failureOf(status, body, correlationId);
  const found = decodeLookup(body, waybill);
  if (!found) throw new IssueError('unavailable', correlationId);
  return found;
}
