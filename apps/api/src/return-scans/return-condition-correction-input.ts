import { createHash } from 'node:crypto';
import type { ReturnConditionCheck, ReturnConditionCorrection } from '@prisma/client';
import type { ReturnConditionRecord } from '@shipde/contracts';
import type { CanonicalFieldError } from '../auth/auth.service';
import {
  BODY_KEYS,
  bodyObject,
  canonicalReceiptId,
  checklistView,
  conditionFields,
  type ConditionInput,
  invalid,
  type KeyedCondition,
} from './return-condition-input';
import { scanKey } from './return-scan-input';

/** D11: why a checklist is corrected; a closed list, no free text. */
export const CORRECTION_REASONS = ['MISCOUNTED', 'MISREAD', 'FOUND_LATER'] as const;
type Reason = (typeof CORRECTION_REASONS)[number];
export type CorrectionInput = ConditionInput & { reason: Reason; revision: number };

const CORRECTION_KEYS: ReadonlySet<string> = new Set([...BODY_KEYS, 'reason', 'revision']);

/**
 * D11: the five answers under the A1 rules, plus `reason` and `revision` (the revision being
 * corrected). Every bad field is named, no value is echoed; a fraction literal is NOT_INTEGER (D2).
 */
export function correctionInput(body: unknown, nonInteger: string | null = null): CorrectionInput {
  const raw = bodyObject(body, nonInteger);
  const { fields, input } = conditionFields(raw, CORRECTION_KEYS);
  const extra: CanonicalFieldError[] = [];
  if (!CORRECTION_REASONS.includes(raw.reason as Reason))
    extra.push({
      field: 'reason',
      code: 'INVALID',
      message: `Chọn một trong: ${CORRECTION_REASONS.join(', ')}`,
    });
  const revision = raw.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
    extra.push({ field: 'revision', code: 'INVALID', message: 'Phiên bản là số nguyên từ 1' });
  if (fields.length || extra.length) invalid([...fields, ...extra]);
  return { ...input, reason: raw.reason as Reason, revision: revision as number };
}

/** The key plus a hash of the canonical receipt id, revision, reason and answers (D12). */
export function keyedCorrection(
  key: unknown,
  receipt_id: string,
  input: CorrectionInput
): KeyedCondition {
  const canonical = JSON.stringify([
    canonicalReceiptId(receipt_id),
    input.revision,
    input.reason,
    input.package,
    input.seal,
    input.item,
    input.received_quantity,
    input.damage,
  ]);
  return {
    idempotency_key: scanKey(key),
    request_hash: createHash('sha256').update(canonical).digest('hex'),
  };
}

type Stored = Pick<
  ReturnConditionCheck,
  'package_state' | 'seal_state' | 'item_state' | 'received_quantity' | 'damage_state'
>;

/** D11: answers equal to the stored ones are not a correction. */
export function sameAnswers(row: Stored, input: ConditionInput): boolean {
  return (
    row.package_state === input.package &&
    row.seal_state === input.seal &&
    row.item_state === input.item &&
    row.received_quantity === input.received_quantity &&
    row.damage_state === input.damage
  );
}

type CheckRow = Parameters<typeof checklistView>[0] &
  Pick<ReturnConditionCheck, 'revision' | 'corrected_at' | 'corrected_by'>;
type CorrectionRow = Omit<
  ReturnConditionCorrection,
  'id' | 'merchant_id' | 'check_id' | 'idempotency_key' | 'request_hash' | 'created_at'
>;

/** The checklist, its revision and its corrections (oldest first) as the contract shows them. */
export function recordView(
  row: CheckRow,
  corrections: CorrectionRow[],
  receipt: { shipment_id: string; waybill: string }
): ReturnConditionRecord {
  return {
    checklist: checklistView(row, receipt),
    revision: row.revision,
    corrected_at: row.corrected_at?.toISOString() ?? null,
    corrected_by: row.corrected_by,
    corrections: corrections.map((c) => ({
      revision: c.revision,
      reason: c.reason as Reason,
      previous: {
        package: c.previous_package_state,
        seal: c.previous_seal_state,
        item: c.previous_item_state,
        received_quantity: c.previous_received_quantity,
        damage: c.previous_damage_state,
        outcome: c.previous_outcome,
      } as ReturnConditionRecord['corrections'][number]['previous'],
      corrected_at: c.corrected_at.toISOString(),
      corrected_by: c.corrected_by,
    })),
  };
}
