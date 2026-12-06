// FEAT-MIS-02 A1: persist re-evaluations of one waybill's missing-statement classification as an
// append-only history (D7, D8 in FEAT-MIS-02.md). The caller (a scheduled job or an import that
// changed data or policy) supplies the clock, the effective policy and the account-level facts;
// the delivery time is read from the shipment itself.
import { Prisma, type PrismaClient } from '@prisma/client';
import {
  decideReevaluation,
  type EvaluationEntry,
  type EvaluationOutcome,
  type ReevaluationCause,
} from './missing-statement-reevaluation';
import { readFrozenRemittances } from './missing-statement-remittance';
import type { MilestoneGap, SettlementTerms } from './settlement-milestones';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const MAX_POLICY_VERSION_ID_LENGTH = 128;

export interface ReevaluateRequest {
  readonly merchant_id: string;
  readonly shipment_id: string;
  readonly now: Date;
  readonly terms: SettlementTerms | null;
  readonly has_statement_line: boolean;
  readonly valid_exclusion: boolean;
  readonly resolveTerms?: (
    carrierAccountId: string,
    deliveredAt: Date | null
  ) => SettlementTerms | null;
}

export type ReevaluateResult =
  | { readonly status: 'NOT_FOUND' }
  | {
      readonly status: 'APPENDED' | 'UNCHANGED' | 'STALE';
      /** The latest entry after this call, or null when the waybill has never been tracked. */
      readonly latest: EvaluationEntry | null;
    };

type Row = Prisma.MissingStatementEvaluationGetPayload<object>;

const isoOrNull = (value: Date | null) => (value === null ? null : value.toISOString());

function toEntry(row: Row): EvaluationEntry {
  return Object.freeze({
    sequence: row.sequence,
    evaluated_at: row.evaluated_at.toISOString(),
    outcome: row.outcome as EvaluationOutcome,
    reason_code: row.reason_code as MilestoneGap | null,
    policy_version_id: row.policy_version_id,
    milestone_a: isoOrNull(row.milestone_a),
    milestone_b: isoOrNull(row.milestone_b),
    milestone_c: isoOrNull(row.milestone_c),
    delivered_at: isoOrNull(row.delivered_at),
    has_statement_line: row.has_statement_line,
    valid_exclusion: row.valid_exclusion,
    causes: Object.freeze([...row.causes] as ReevaluationCause[]),
  });
}

/** Type-checks ids before any query; messages name the field only, never a submitted value. */
function ids(merchantId: unknown, shipmentId: unknown) {
  if (typeof merchantId !== 'string' || !UUID.test(merchantId))
    throw new TypeError('merchant_id must be a UUID');
  if (typeof shipmentId !== 'string' || !UUID.test(shipmentId))
    throw new TypeError('shipment_id must be a UUID');
  return { merchant_id: merchantId.toLowerCase(), shipment_id: shipmentId.toLowerCase() };
}

/**
 * Re-evaluates one waybill and appends a history entry when the result or an input fact changed.
 * READ COMMITTED: the shipment row lock (FOR NO KEY UPDATE) serializes evaluations of the same
 * waybill, and the latest-entry read runs after the lock is granted, so it sees an entry a
 * concurrent evaluation committed while this one waited. The unique sequence is the backstop.
 * A shipment that does not belong to merchant_id is NOT_FOUND; nothing is read or written for it.
 */
export async function reevaluateMissingStatement(
  db: PrismaClient,
  request: ReevaluateRequest
): Promise<ReevaluateResult> {
  const key = ids(request?.merchant_id, request?.shipment_id);
  const versionId: unknown = request.terms?.policy_version_id;
  if (typeof versionId === 'string' && versionId.length > MAX_POLICY_VERSION_ID_LENGTH)
    throw new TypeError('policy_version_id is too long');
  return db.$transaction(
    async (tx) => {
      const shipment = await tx.$queryRaw<{ delivered_at: Date | null }[]>`
        SELECT "delivered_at" FROM "shipments"
        WHERE "id" = ${key.shipment_id}::uuid AND "merchant_id" = ${key.merchant_id}::uuid
        FOR NO KEY UPDATE`;
      if (shipment.length === 0) return { status: 'NOT_FOUND' as const };
      const last = await tx.missingStatementEvaluation.findFirst({
        where: key,
        orderBy: { sequence: 'desc' },
      });
      const previous = last ? toEntry(last) : null;
      const [state] = await tx.$queryRaw<
        {
          delivered: boolean;
          carrier_account_id: string;
          delivered_at: Date | null;
        }[]
      >`
        SELECT missing_statement_is_delivered(s.id, s.current_status) AS delivered,
          s.carrier_account_id, missing_statement_delivery_time(s.id, s.delivered_at) AS delivered_at
        FROM shipments s
        WHERE s.id = ${key.shipment_id}::uuid AND s.merchant_id = ${key.merchant_id}::uuid`;
      if (!state.delivered) {
        if (!previous || previous.outcome === 'SHIPMENT_NOT_DELIVERED')
          return { status: 'UNCHANGED' as const, latest: previous };
        const [exit] = await tx.$queryRaw<Row[]>`
          SELECT * FROM append_missing_statement_delivery_exit(
            ${key.merchant_id}::uuid, ${key.shipment_id}::uuid
          )`;
        return exit
          ? { status: 'APPENDED' as const, latest: toEntry(exit) }
          : { status: 'UNCHANGED' as const, latest: previous };
      }
      const remittance = request.resolveTerms
        ? ((
            await readFrozenRemittances(tx, key.merchant_id, [
              {
                id: key.shipment_id,
                carrier_account_id: state.carrier_account_id,
              },
            ])
          ).get(key.shipment_id) ?? null)
        : undefined;
      const decision = decideReevaluation(previous, {
        now: request.now,
        delivered_at: request.resolveTerms ? state.delivered_at : shipment[0].delivered_at,
        terms: request.resolveTerms
          ? request.resolveTerms(state.carrier_account_id, state.delivered_at)
          : request.terms,
        has_statement_line: request.has_statement_line,
        valid_exclusion: request.valid_exclusion,
        remittance,
      });
      if (decision.kind !== 'APPEND') return { status: decision.kind, latest: previous };
      const e = decision.entry;
      const date = (value: string | null) => (value === null ? null : new Date(value));
      await tx.missingStatementEvaluation.create({
        data: {
          ...key,
          sequence: e.sequence,
          evaluated_at: new Date(e.evaluated_at),
          outcome: e.outcome,
          reason_code: e.reason_code,
          policy_version_id: e.policy_version_id,
          milestone_a: date(e.milestone_a),
          milestone_b: date(e.milestone_b),
          milestone_c: date(e.milestone_c),
          delivered_at: date(e.delivered_at),
          has_statement_line: e.has_statement_line,
          valid_exclusion: e.valid_exclusion,
          causes: [...e.causes],
        },
      });
      return { status: 'APPENDED' as const, latest: e };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
  );
}

/** The full history of one waybill of merchant_id, oldest first; empty for another tenant's. */
export async function missingStatementHistory(
  db: PrismaClient,
  merchantId: string,
  shipmentId: string
): Promise<EvaluationEntry[]> {
  const rows = await db.missingStatementEvaluation.findMany({
    where: ids(merchantId, shipmentId),
    orderBy: { sequence: 'asc' },
  });
  return rows.map(toEntry);
}

// Newest first. Entries are immutable and sequence is unique within the shipment, so a newly
// appended entry cannot move an older entry between pages after a cursor has been issued.
export async function missingStatementHistoryPage(
  db: Pick<Prisma.TransactionClient, 'missingStatementEvaluation'>,
  merchantId: string,
  shipmentId: string,
  beforeSequence?: number
) {
  const pageSize = 50;
  const rows = await db.missingStatementEvaluation.findMany({
    where: {
      ...ids(merchantId, shipmentId),
      ...(beforeSequence === undefined ? {} : { sequence: { lt: beforeSequence } }),
    },
    take: pageSize + 1,
    orderBy: { sequence: 'desc' },
  });
  const items = rows.slice(0, pageSize).map((row) => {
    const { causes, ...entry } = toEntry(row);
    return { ...entry, causes: [...causes] };
  });
  return {
    items,
    next_before_sequence: rows.length > pageSize ? items[pageSize - 1].sequence : null,
  };
}
