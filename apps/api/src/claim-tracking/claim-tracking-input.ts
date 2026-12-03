import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';

/** D2: the closed command kinds and carrier outcomes; the SQL CHECK lists exactly these. */
export const TRACKING_KINDS = ['CARRIER_REFERENCE', 'CARRIER_RESPONSE', 'SUPPLEMENT'] as const;
export const OUTCOMES = ['ACCEPTED_FULL', 'ACCEPTED_PARTIAL', 'REJECTED'] as const;
export type TrackingKind = (typeof TRACKING_KINDS)[number];
export type CarrierOutcome = (typeof OUTCOMES)[number];

export type TrackingCommand =
  | { kind: 'CARRIER_REFERENCE'; carrier_reference: string }
  | { kind: 'CARRIER_RESPONSE'; outcome: CarrierOutcome; accepted_amount: number | null }
  | { kind: 'SUPPLEMENT' };

const KEY = /^[\x21-\x7e]{16,128}$/;
/** A carrier ticket number: letters, digits and `.`, `_`, `/`, `-`, at most 64 characters. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const ALLOWED: Record<TrackingKind, readonly string[]> = {
  CARRIER_REFERENCE: ['kind', 'carrier_reference'],
  CARRIER_RESPONSE: ['kind', 'outcome', 'accepted_amount'],
  SUPPLEMENT: ['kind'],
};

type Field = { field: string; code: string };

export function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu cập nhật khiếu nại không hợp lệ',
    false,
    undefined,
    fields.map((f) => ({ ...f, message: 'Kiểm tra trường này' }))
  );
}

const isKind = (v: unknown): v is TrackingKind =>
  typeof v === 'string' && (TRACKING_KINDS as readonly string[]).includes(v);
const isOutcome = (v: unknown): v is CarrierOutcome =>
  typeof v === 'string' && (OUTCOMES as readonly string[]).includes(v);

function key(value: unknown, fields: Field[]): void {
  if (typeof value !== 'string' || !KEY.test(value))
    fields.push({ field: 'Idempotency-Key', code: value === undefined ? 'REQUIRED' : 'INVALID' });
}

function outcomeFields(record: Record<string, unknown>, fields: Field[]): void {
  if (!Object.hasOwn(record, 'outcome'))
    return void fields.push({ field: 'outcome', code: 'REQUIRED' });
  if (!isOutcome(record.outcome)) return void fields.push({ field: 'outcome', code: 'INVALID' });
  const has = Object.hasOwn(record, 'accepted_amount');
  if (record.outcome !== 'ACCEPTED_PARTIAL') {
    if (has) fields.push({ field: 'accepted_amount', code: 'NOT_ALLOWED' });
    return;
  }
  const amount = record.accepted_amount;
  if (!has) fields.push({ field: 'accepted_amount', code: 'REQUIRED' });
  else if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0)
    fields.push({ field: 'accepted_amount', code: 'INVALID' });
}

/**
 * D2: one closed body per kind and a 16–128 character printable ASCII Idempotency-Key. Field names
 * and codes only: submitted values never enter an error body.
 */
export function trackingInput(body: unknown, idempotencyKey: unknown) {
  const fields: Field[] = [];
  key(idempotencyKey, fields);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid([...fields, { field: 'body', code: 'INVALID' }]);
  }
  const record = body as Record<string, unknown>;
  if (!Object.hasOwn(record, 'kind')) invalid([...fields, { field: 'kind', code: 'REQUIRED' }]);
  if (!isKind(record.kind)) invalid([...fields, { field: 'kind', code: 'INVALID' }]);
  const kind = record.kind;
  for (const name of Object.keys(record))
    if (!ALLOWED[kind].includes(name)) fields.push({ field: name, code: 'UNKNOWN_FIELD' });
  if (kind === 'CARRIER_REFERENCE') {
    const ref = record.carrier_reference;
    if (!Object.hasOwn(record, 'carrier_reference'))
      fields.push({ field: 'carrier_reference', code: 'REQUIRED' });
    else if (typeof ref !== 'string' || !REFERENCE.test(ref))
      fields.push({ field: 'carrier_reference', code: 'INVALID' });
  }
  if (kind === 'CARRIER_RESPONSE') outcomeFields(record, fields);
  if (fields.length) invalid(fields);
  const command: TrackingCommand =
    kind === 'CARRIER_REFERENCE'
      ? { kind, carrier_reference: record.carrier_reference as string }
      : kind === 'CARRIER_RESPONSE'
        ? {
            kind,
            outcome: record.outcome as CarrierOutcome,
            accepted_amount:
              record.outcome === 'ACCEPTED_PARTIAL' ? (record.accepted_amount as number) : null,
          }
        : { kind };
  return { key: idempotencyKey as string, command };
}

/** D4: what the key is bound to: the claim and the whole command, in a fixed field order. */
export function trackingRequestHash(claimId: string, command: TrackingCommand): string {
  const parts = [
    'claim-tracking:v1',
    claimId.toLowerCase(),
    command.kind,
    command.kind === 'CARRIER_REFERENCE' ? command.carrier_reference : '',
    command.kind === 'CARRIER_RESPONSE' ? command.outcome : '',
    command.kind === 'CARRIER_RESPONSE' ? String(command.accepted_amount ?? '') : '',
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
