import { sessionFetch as fetch } from '@/lib/session-transport';
import type { SettlementBatch, SettlementBatchBankMatchInput } from '@shipde/contracts';
import { correlationOf, isBatch } from './batch-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** One FEAT-BAT-02 A1 write: its target and the strict body of its own dimension (D12). */
export type BatchCommand =
  | {
      kind: 'register';
      periodId: string;
      body: {
        external_batch_ref: string;
        carrier_reported_amount_vnd: number;
        carrier_reported_waybill_count?: number;
      };
    }
  | { kind: 'transfer'; periodId: string; batchId: string; body: { reported_on: string } }
  | { kind: 'bank'; periodId: string; batchId: string; body: SettlementBatchBankMatchInput };

export type FailReason =
  | 'invalid'
  | 'too-large'
  | 'forbidden'
  | 'not-found'
  | 'batch-exists'
  | 'already-reported'
  | 'period-closed'
  | 'conflict';

/** D13: `unknown` is the only outcome after which the same command may be sent again. */
export type WriteOutcome =
  | { status: 'done'; batch: SettlementBatch; correlationId: string | null }
  | { status: 'session' }
  | { status: 'failed'; reason: FailReason; field: string | null; correlationId: string | null }
  | { status: 'unknown'; correlationId: string | null };

const FIELDS = [
  'external_batch_ref',
  'carrier_reported_amount_vnd',
  'carrier_reported_waybill_count',
  'reported_on',
  'received_amount_vnd',
  'reason',
  'expected_version',
];
const CONFLICTS: Record<string, FailReason> = {
  BATCH_EXISTS: 'batch-exists',
  ALREADY_REPORTED: 'already-reported',
  PERIOD_CLOSED: 'period-closed',
};
const BY_STATUS: Record<number, FailReason> = {
  400: 'invalid',
  403: 'forbidden',
  404: 'not-found',
  413: 'too-large',
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function pathOf(command: BatchCommand): string {
  const base = `/audit-periods/${encodeURIComponent(command.periodId)}/settlement-batches`;
  if (command.kind === 'register') return base;
  const leaf = command.kind === 'transfer' ? 'carrier-transfer' : 'bank-match';
  return `${base}/${encodeURIComponent(command.batchId)}/${leaf}`;
}

/** The answer is the batch this command targets, carrying the value it just sent. */
function answers(command: BatchCommand, v: unknown): v is SettlementBatch {
  if (!isBatch(v, command.periodId)) return false;
  if (command.kind === 'register')
    return (
      v.external_batch_ref === command.body.external_batch_ref &&
      v.carrier_reported_amount_vnd === command.body.carrier_reported_amount_vnd
    );
  if (v.id !== command.batchId) return false;
  if (command.kind === 'transfer') return v.carrier_reported_on === command.body.reported_on;
  return (
    v.bank_observed_amount_vnd === command.body.received_amount_vnd &&
    (v.bank_observation_version === command.body.expected_version ||
      v.bank_observation_version === command.body.expected_version + 1)
  );
}

/** D14: the error's code and a known field name only; the server's message is never kept. */
function failure(status: number, body: unknown, correlationId: string | null): WriteOutcome {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const fields = Array.isArray(error.fields) ? error.fields : [];
  const named = fields.find((f): f is Json => isObject(f) && FIELDS.includes(f.field as string));
  const field = named ? (named.field as string) : null;
  const code = typeof error.code === 'string' ? error.code : '';
  if (status === 409)
    return { status: 'failed', reason: CONFLICTS[code] ?? 'conflict', field: null, correlationId };
  const reason = BY_STATUS[status];
  if (reason) return { status: 'failed', reason, field, correlationId };
  return { status: 'unknown', correlationId };
}

/** Sends one command. No answer, 5xx or an unreadable success leaves the outcome unknown (D13). */
export async function sendBatchCommand(
  token: string,
  command: BatchCommand
): Promise<WriteOutcome> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${pathOf(command)}`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command.body),
    });
  } catch {
    return { status: 'unknown', correlationId: null };
  }
  if (res.status === 401) return { status: 'session' };
  const body: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, body);
  const expected = command.kind === 'register' ? 201 : 200;
  if (res.status !== expected) return failure(res.status, body, correlationId);
  const ok = isObject(body) && isObject(body.meta) && answers(command, body.data);
  return ok
    ? { status: 'done', batch: body.data as SettlementBatch, correlationId }
    : { status: 'unknown', correlationId };
}
