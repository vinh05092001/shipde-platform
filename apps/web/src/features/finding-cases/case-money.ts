import type { FindingCase } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionOwner,
} from '../claim-policies/session-request';
import { codeOf, outcomeOf, type CaseOutcome } from './finding-case-api';

/** The two levels a person may record (FEAT-CAS-02 A1 D9); received_vnd needs bank evidence. */
export const RECORDABLE = ['verified_vnd', 'accepted_vnd'] as const;
export type Recordable = (typeof RECORDABLE)[number];
export type MoneyLevels = Partial<Record<Recordable, number>>;
export type MoneyDrafts = Record<Recordable, string>;

/** Cases whose money can no longer change (A1 D5, Slice B D12). */
const CLOSED: ReadonlySet<FindingCase['status']> = new Set([
  'DISMISSED',
  'CLOSED_RECOVERED',
  'CLOSED_UNRECOVERED',
]);
export const isClosed = (findingCase: FindingCase) => CLOSED.has(findingCase.status);

/** A level as the form shows it: grouped digits without `đ`, empty when never recorded. */
export const draftOf = (value: number | null) =>
  value === null ? '' : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export const draftsOf = (findingCase: FindingCase): MoneyDrafts => ({
  verified_vnd: draftOf(findingCase.verified_vnd),
  accepted_vnd: draftOf(findingCase.accepted_vnd),
});

// Whole VND: plain digits, or groups of three after `.` or a space; an optional trailing `đ` (D11).
const WHOLE_VND = /^(?:\d+|\d{1,3}(?:[. ]\d{3})+)(?:\s?đ)?$/;

/** The amount typed in one field: null when empty, undefined when it is not whole safe VND. */
export function parseVnd(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (!WHOLE_VND.test(trimmed)) return undefined;
  const value = Number(trimmed.replace(/[^\d]/g, ''));
  return Number.isSafeInteger(value) ? value : undefined;
}

export type FieldErrors = Partial<Record<Recordable, string>>;
export type MoneyChange =
  | { kind: 'send'; levels: MoneyLevels }
  | { kind: 'invalid'; errors: FieldErrors }
  | { kind: 'unchanged' };

/** What one save sends (D11): only the levels that differ from the case, or why nothing is sent. */
export function moneyChange(drafts: MoneyDrafts, findingCase: FindingCase): MoneyChange {
  const errors: FieldErrors = {};
  const levels: MoneyLevels = {};
  for (const level of RECORDABLE) {
    const value = parseVnd(drafts[level]);
    const stored = findingCase[level];
    if (value === undefined) errors[level] = 'Nhập số tiền nguyên (đồng), ví dụ 1.250.000.';
    else if (value === null && stored !== null)
      errors[level] = 'Không thể xóa số tiền đã ghi; nhập số tiền đúng để sửa.';
    else if (value !== null && value !== stored) levels[level] = value;
  }
  if (Object.keys(errors).length > 0) return { kind: 'invalid', errors };
  return Object.keys(levels).length > 0 ? { kind: 'send', levels } : { kind: 'unchanged' };
}

/** One save's outcome: a case outcome, or `closed` for 409 CASE_CLOSED (D13). */
export type MoneyOutcome = Omit<CaseOutcome, 'kind'> & { kind: CaseOutcome['kind'] | 'closed' };

/** PATCH updateFindingCaseMoney with the integer levels. Never throws (it is never aborted). */
export async function requestMoney(
  owner: SessionOwner | null,
  findingId: string,
  levels: MoneyLevels
): Promise<MoneyOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  const path = `/api/v1/findings/${encodeURIComponent(findingId)}/case/money`;
  try {
    const answer = await sessionRequest(owner, path, {
      method: 'PATCH',
      body: JSON.stringify(levels),
      signal: new AbortController().signal,
    });
    const outcome = outcomeOf(answer, findingId, fallback);
    if (answer.outcome !== 'answered') return outcome;
    if (answer.status === 409 && codeOf(answer.body) === 'CASE_CLOSED')
      return { ...outcome, kind: 'closed' };
    if (answer.status === 413) return { ...outcome, kind: 'rejected' };
    // The contract never answers a PATCH with CASE_NOT_OPENED on an open case: unknown.
    if (outcome.kind === 'not-opened' || outcome.kind === 'conflict')
      return { ...outcome, kind: 'unknown' };
    return outcome;
  } catch {
    // A network failure: after an owner change it is `replaced`, otherwise unknown (D13).
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

export type MoneyNotice = [id: string, tone: 'ok' | 'warn' | 'risk', title: string, detail: string];

/** The notice under the form for one save outcome (D13); server text is never shown. */
export function moneyNotice(outcome: MoneyOutcome): MoneyNotice | null {
  switch (outcome.kind) {
    case 'case':
      return ['money-saved', 'ok', 'Đã lưu số tiền', 'Hồ sơ hiển thị số tiền vừa được ghi.'];
    case 'closed':
      return [
        'money-closed',
        'risk',
        'Hồ sơ đã đóng (409)',
        'Số tiền của hồ sơ đã đóng không thể thay đổi. Không có gì được ghi. Tải lại trang để xem trạng thái mới.',
      ];
    case 'forbidden':
      return [
        'money-forbidden',
        'risk',
        'Tài khoản này không có quyền ghi số tiền (403)',
        'Cần quyền xác minh/gửi khiếu nại. Không có gì được ghi.',
      ];
    case 'not-found':
      return [
        'money-not-found',
        'risk',
        'Tài khoản này không ghi được số tiền cho phát hiện này (404)',
        'Phát hiện nằm ngoài chi nhánh hoặc kho bạn được giao để ghi, hoặc không còn tồn tại. Không có gì được ghi.',
      ];
    case 'rejected':
      return [
        'money-rejected',
        'risk',
        'Yêu cầu ghi số tiền không hợp lệ',
        'Không có gì được ghi. Tải lại trang rồi thử lại.',
      ];
    case 'unknown':
      return [
        'money-unknown',
        'warn',
        'Chưa rõ số tiền đã được lưu chưa',
        'Lưu lại là an toàn: cùng số tiền không ghi thêm lần nào.',
      ];
    default:
      return null; // `session` and `replaced` replace the panel.
  }
}
