import { createHash } from 'node:crypto';
import type { ReturnConditionCheck } from '@prisma/client';
import type { ReturnConditionChecklist } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { scanKey } from './return-scan-input';

/** D2: the five checklist answers, each a closed list. */
export const CHECKLIST = {
  package: ['INTACT', 'DAMAGED'],
  seal: ['INTACT', 'BROKEN', 'NONE'],
  item: ['MATCHES', 'WRONG_ITEM', 'EMPTY'],
  damage: ['NONE', 'MINOR', 'MAJOR'],
} as const;
export const MAX_QUANTITY = 99_999;

type Answers = { [K in keyof typeof CHECKLIST]: (typeof CHECKLIST)[K][number] };
export type ConditionInput = Answers & { received_quantity: number };
export type KeyedCondition = { idempotency_key: string; request_hash: string };
type CheckRow = Pick<
  ReturnConditionCheck,
  | 'id'
  | 'return_record_id'
  | 'package_state'
  | 'seal_state'
  | 'item_state'
  | 'received_quantity'
  | 'expected_quantity'
  | 'damage_state'
  | 'outcome'
  | 'checked_at'
  | 'checked_by'
>;

export const BODY_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(CHECKLIST),
  'received_quantity',
]);

export function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Phiếu kiểm tra tình trạng hàng hoàn chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

const oneOf = (list: readonly string[], value: unknown): value is string =>
  typeof value === 'string' && list.includes(value);

/**
 * D2: the body is exactly the five answers. Types are checked before membership, every bad field is
 * named and no submitted value is echoed. An empty parcel and a zero count must agree (D3).
 * `nonInteger` is the field the body reader found holding a fraction or exponent literal (`3.0`),
 * which JSON.parse would have turned into an integer: it is refused as NOT_INTEGER, here, after the
 * guards, never by the reader.
 */
export function conditionInput(body: unknown, nonInteger: string | null = null): ConditionInput {
  const raw = bodyObject(body, nonInteger);
  const { fields, input } = conditionFields(raw, BODY_KEYS);
  if (fields.length) invalid(fields);
  return input;
}

/** The JSON object of a checklist body; a noted non-integer literal is NOT_INTEGER first (D2). */
export function bodyObject(body: unknown, nonInteger: string | null): Record<string, unknown> {
  if (nonInteger !== null)
    return invalid([
      { field: nonInteger, code: 'NOT_INTEGER', message: 'Số chỉ được là số nguyên' },
    ]);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return invalid([{ field: 'body', code: 'INVALID', message: 'Phải là một đối tượng JSON' }]);
  return body as Record<string, unknown>;
}

/**
 * The five answers of `raw` and every field error: keys outside `allowed`, answers outside their
 * lists, a bad count and the empty/zero rule. The input is meaningful only when no error is listed.
 */
export function conditionFields(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>
): { fields: CanonicalFieldError[]; input: ConditionInput } {
  const fields: CanonicalFieldError[] = Object.keys(raw)
    .filter((key) => !allowed.has(key))
    .map((field) => ({ field, code: 'UNKNOWN_FIELD', message: 'Trường không được hỗ trợ' }));
  for (const [field, list] of Object.entries(CHECKLIST))
    if (!oneOf(list, raw[field]))
      fields.push({ field, code: 'INVALID', message: `Chọn một trong: ${list.join(', ')}` });
  const qty = raw.received_quantity;
  const count = typeof qty === 'number' && Number.isSafeInteger(qty) ? qty : -1;
  if (count < 0 || count > MAX_QUANTITY)
    fields.push({
      field: 'received_quantity',
      code: 'INVALID',
      message: `Số lượng là số nguyên từ 0 đến ${MAX_QUANTITY}`,
    });
  else if ((raw.item === 'EMPTY') !== (count === 0))
    fields.push({
      field: 'received_quantity',
      code: 'INCONSISTENT',
      message: 'Bưu kiện rỗng phải có số lượng 0, và số lượng 0 nghĩa là bưu kiện rỗng',
    });
  const input: ConditionInput = {
    package: raw.package as Answers['package'],
    seal: raw.seal as Answers['seal'],
    item: raw.item as Answers['item'],
    damage: raw.damage as Answers['damage'],
    received_quantity: count,
  };
  return { fields, input };
}

/**
 * The receipt id in the one spelling PostgreSQL stores: a UUID is case-insensitive, so `ABC…` and
 * `abc…` name the same receipt and must hash and compare alike (D4).
 */
export const canonicalReceiptId = (receipt_id: string): string => receipt_id.toLowerCase();

/** The key plus a hash of the canonical receipt id and the normalised answers (D4). */
export function keyedCondition(
  key: unknown,
  receipt_id: string,
  input: ConditionInput
): KeyedCondition {
  const canonical = JSON.stringify([
    canonicalReceiptId(receipt_id),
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

type Quantity = 'MATCH' | 'SHORT' | 'OVER' | 'UNVERIFIED';

export function quantityResult(received: number, expected: number | null): Quantity {
  if (expected === null) return 'UNVERIFIED';
  if (received === expected) return 'MATCH';
  return received < expected ? 'SHORT' : 'OVER';
}

/**
 * D3: the issues the answers raise, in checklist order. A missing seal (`NONE`) and an unknown
 * expectation (`UNVERIFIED`) are facts, not issues; everything else that is not clean is an issue.
 */
export function issuesOf(
  answers: Pick<ConditionInput, 'package' | 'seal' | 'item' | 'damage'>,
  quantity: Quantity
): string[] {
  const issues: string[] = [];
  if (answers.package === 'DAMAGED') issues.push('PACKAGE_DAMAGED');
  if (answers.seal === 'BROKEN') issues.push('SEAL_BROKEN');
  if (answers.item === 'WRONG_ITEM') issues.push('WRONG_ITEM');
  if (answers.item === 'EMPTY') issues.push('EMPTY_PARCEL');
  if (quantity === 'SHORT') issues.push('QUANTITY_SHORT');
  if (quantity === 'OVER') issues.push('QUANTITY_OVER');
  if (answers.damage !== 'NONE') issues.push('GOODS_DAMAGED');
  return issues;
}

/** The stored checklist as the contract shows it; issues are re-derived from the stored answers. */
export function checklistView(
  row: CheckRow,
  receipt: { shipment_id: string; waybill: string }
): ReturnConditionChecklist {
  const answers = {
    package: row.package_state,
    seal: row.seal_state,
    item: row.item_state,
    damage: row.damage_state,
  } as Pick<ConditionInput, 'package' | 'seal' | 'item' | 'damage'>;
  const result = quantityResult(row.received_quantity, row.expected_quantity);
  return {
    id: row.id,
    receipt_id: row.return_record_id,
    shipment_id: receipt.shipment_id,
    waybill: receipt.waybill,
    ...answers,
    quantity: {
      received: row.received_quantity,
      expected: row.expected_quantity,
      result,
    },
    outcome: row.outcome as 'OK' | 'ISSUE',
    issues: issuesOf(answers, result) as ReturnConditionChecklist['issues'],
    checked_at: row.checked_at.toISOString(),
    checked_by: row.checked_by,
  };
}
