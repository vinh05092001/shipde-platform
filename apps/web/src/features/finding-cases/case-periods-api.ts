import type { FindingCase, FindingCasePeriods } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from '../claim-policies/session-request';
import { isTimestamp } from '../exceptions/timestamp';
import { PERIOD } from './case-periods';
import { correlationOf, hasExactly, isRecord, isUuid } from './finding-case-api';

/**
 * Every outcome of one periods request (FEAT-CAS-04 Slice B, D12, D13). `periods` carries the
 * decoded list (`created` only for a 201 carry); `rejected` is a 400 with the refused month's
 * `refusal` code; `session` is a 401 for the stored session; `replaced` is an answer for a session
 * another tab replaced; `unknown` is a 5xx, a network failure or an answer outside the contract.
 */
export interface PeriodsOutcome {
  kind:
    | 'periods'
    | 'rejected'
    | 'not-found'
    | 'forbidden'
    | 'conflict'
    | 'session'
    | 'replaced'
    | 'unknown';
  correlationId: string;
  periods?: FindingCasePeriods;
  created?: boolean;
  refusal?: Refusal | null;
}

export const REFUSALS = ['NOT_AFTER_ORIGIN', 'TOO_FAR_AHEAD', 'INVALID_FORMAT'] as const;
export type Refusal = (typeof REFUSALS)[number];

/** The case the section shows: its answers must be for this case and finding (D12). */
export type ShownCase = Pick<FindingCase, 'id' | 'finding_id'>;

const isPeriod = (v: unknown): v is string => typeof v === 'string' && PERIOD.test(v);
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const LINK_KEYS = ['period', 'carried_by', 'carried_at'];

/**
 * `FindingCasePeriodsResponse` exactly as OpenAPI publishes it, for the shown case (D12): carried
 * periods strictly ascending (the API orders by period and links each once), each after the origin.
 */
export function decodePeriods(body: unknown, shown: ShownCase): FindingCasePeriods | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(meta, ['correlation_id']) || typeof meta.correlation_id !== 'string') return null;
  if (!hasExactly(data, ['case_id', 'finding_id', 'origin_period', 'periods'])) return null;
  if (!isUuid(data.case_id) || !sameId(data.case_id, shown.id)) return null;
  if (!isUuid(data.finding_id) || !sameId(data.finding_id, shown.finding_id)) return null;
  if (!isPeriod(data.origin_period) || !Array.isArray(data.periods)) return null;
  let previous = data.origin_period;
  for (const link of data.periods as unknown[]) {
    if (!hasExactly(link, LINK_KEYS) || !isPeriod(link.period) || link.period <= previous)
      return null;
    if (!isUuid(link.carried_by) || !isTimestamp(link.carried_at)) return null;
    previous = link.period;
  }
  return data as unknown as FindingCasePeriods;
}

/** Only `error.fields[].code` of the `period` field is read from a 400, never a message (D12). */
export function refusalOf(body: unknown): Refusal | null {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const fields: unknown[] = Array.isArray(error?.fields) ? error.fields : [];
  for (const field of fields) {
    if (!isRecord(field) || field.field !== 'period') continue;
    const code = REFUSALS.find((r) => r === field.code);
    if (code) return code;
  }
  return null;
}

/** The outcome of one answer for the shown case (D12, D13). */
export function periodsOutcomeOf(
  answer: SessionAnswer,
  shown: ShownCase,
  fallback: string
): PeriodsOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  const { status, body } = answer;
  if (status === 200 || status === 201) {
    const periods = decodePeriods(body, shown);
    if (!periods) return { kind: 'unknown', correlationId };
    return { kind: 'periods', correlationId, periods, created: status === 201 };
  }
  if (status === 400) return { kind: 'rejected', correlationId, refusal: refusalOf(body) };
  if (status === 403) return { kind: 'forbidden', correlationId };
  if (status === 404) return { kind: 'not-found', correlationId };
  if (status === 409) return { kind: 'conflict', correlationId };
  return { kind: 'unknown', correlationId };
}

const periodsPath = (findingId: string, period: string | null) =>
  `/api/v1/findings/${encodeURIComponent(findingId)}/case/periods${
    period === null ? '' : `/${encodeURIComponent(period)}`
  }`;

/**
 * GET the periods (listFindingCasePeriods) when `period` is null, else PUT without a body
 * (carryFindingCaseForward). Never throws but on abort (D11).
 */
export async function requestPeriods(
  owner: SessionOwner | null,
  shown: ShownCase,
  period: string | null,
  signal: AbortSignal
): Promise<PeriodsOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  const method = period === null ? 'GET' : 'PUT';
  try {
    const answer = await sessionRequest(owner, periodsPath(shown.finding_id, period), {
      method,
      signal,
    });
    return periodsOutcomeOf(answer, shown, fallback);
  } catch (error) {
    if (signal.aborted) throw error;
    // A network failure: after an owner change it is `replaced`, otherwise unknown (D13).
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}
