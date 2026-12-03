import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isJsonMediaType } from '../addresses/address-body-parser';
import { hasDuplicateTopLevelKey } from '../carrier-statements/statement-body-parser';

/** RBAC matrix "Verify/submit claim": recording what was verified, accepted or received (D3). */
export const MONEY_PERMISSION = 'claim:verify_submit';

/** The three levels kept beside suspected_vnd, which comes only from the finding (D1). */
export const MONEY_LEVELS = ['verified_vnd', 'accepted_vnd', 'received_vnd'] as const;
export type MoneyLevel = (typeof MONEY_LEVELS)[number];

/**
 * D9 (BR-BNK-04): the levels a person may record in A1. received_vnd needs bank/payment evidence,
 * which this slice has no way to verify, so it stays null and is not writable here.
 */
export const RECORDABLE_LEVELS = ['verified_vnd', 'accepted_vnd'] as const;
export type RecordableLevel = (typeof RECORDABLE_LEVELS)[number];
export type MoneyLevels = Partial<Record<RecordableLevel, bigint>>;

/** Cases in these states are finished: their money can no longer change (D5). */
export const CLOSED_STATES: ReadonlySet<string> = new Set([
  'DISMISSED',
  'CLOSED_RECOVERED',
  'CLOSED_UNRECOVERED',
]);

/** An integer JSON number literal: no fraction, no exponent, no leading zeros. */
const INTEGER_LITERAL = /^-?(?:0|[1-9]\d*)$/;

type SourceContext = { source?: string };

/**
 * D4: strict reading of the request body. Exactly `application/json` with valid UTF-8, no repeated
 * top-level key (JSON.parse would keep the last one silently), and every number written as an
 * integer literal: `1.0` or `1e3` becomes NaN here so validation rejects it instead of rounding.
 */
export function parseCaseMoneyBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  const body: unknown = JSON.parse(text, (_key, value: unknown, context?: SourceContext) =>
    typeof value === 'number' && !INTEGER_LITERAL.test(context?.source ?? '') ? Number.NaN : value
  );
  if (hasDuplicateTopLevelKey(text)) throw new Error('duplicate key');
  return body;
}

function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Số tiền hồ sơ không hợp lệ',
    false,
    undefined,
    fields
  );
}

function isLevel(key: string): key is RecordableLevel {
  return (RECORDABLE_LEVELS as readonly string[]).includes(key);
}

/**
 * D4: a non-empty object naming only the recordable levels (verified_vnd, accepted_vnd), each a whole number of VND in
 * 0..MAX_SAFE_INTEGER. Field errors name a known field (or `body`) and a code; no submitted text is echoed.
 */
export function moneyLevelsInput(body: unknown): MoneyLevels {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return invalid([{ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' }]);
  const fields: CanonicalFieldError[] = [];
  const levels: MoneyLevels = {};
  let unknown = 0;
  for (const [key, value] of Object.entries(body)) {
    if (key === 'received_vnd') {
      // D9 (BR-BNK-04): an amount is received only with bank/payment evidence, not on someone's word.
      fields.push({
        field: key,
        code: 'EVIDENCE_REQUIRED',
        message: 'Số tiền đã nhận cần chứng từ ngân hàng/thanh toán',
      });
    } else if (!isLevel(key)) {
      // The submitted key is client text: it is counted, never echoed back.
      if (!unknown++)
        fields.push({ field: 'body', code: 'NOT_ALLOWED', message: 'Có trường không được ghi' });
    } else if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      fields.push({ field: key, code: 'INVALID_AMOUNT', message: 'Cần số nguyên VND không âm' });
    } else {
      levels[key] = BigInt(value);
    }
  }
  if (fields.length) return invalid(fields);
  if (!Object.keys(levels).length)
    return invalid([{ field: 'body', code: 'REQUIRED', message: 'Cần ít nhất một mức tiền' }]);
  return levels;
}
