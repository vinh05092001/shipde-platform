import type { SettlementPolicy } from '@shipde/contracts';
import { isObject } from '@/features/claim-policies/claim-policies-api';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { correlationOf, isSettlementPolicy } from './settlement-policies-api';

export const APPROVE_PERMISSION = 'reconciliation:approve_rate_policy';
const REASON_MAX = 500;

/** The D12 reason rules, checked before sending; the API still decides. Null when valid. */
export function reasonProblem(reason: string): string | null {
  const nfc = reason.normalize('NFC');
  if (nfc.trim().length === 0) return 'Hãy nhập lý do từ chối.';
  if (/\p{Cc}/u.test(nfc)) return 'Lý do không được chứa ký tự điều khiển hoặc xuống dòng.';
  if ([...nfc].length > REASON_MAX) return `Lý do tối đa ${REASON_MAX} ký tự.`;
  return null;
}

export interface ReviewAccess {
  author: boolean;
  approve: boolean;
}

/** Which actions a row offers (D16). `selfNote` explains a hidden review for its own maker. */
export function actionsFor(
  policy: Pick<SettlementPolicy, 'status' | 'created_by' | 'submitted_by'>,
  access: ReviewAccess,
  userId: string | null
) {
  const submit = policy.status === 'DRAFT' && access.author;
  if (policy.status !== 'PENDING_REVIEW' || !access.approve)
    return { submit, review: false, selfNote: null };
  const own = userId !== null && (userId === policy.created_by || userId === policy.submitted_by);
  return {
    submit,
    review: !own,
    selfNote: own ? 'Bạn đã soạn hoặc gửi duyệt phiên bản này nên không thể tự duyệt.' : null,
  };
}

export type OutcomeKind =
  | 'done'
  | 'invalid'
  | 'self'
  | 'forbidden'
  | 'gone'
  | 'overlap'
  | 'stale'
  | 'unknown'
  | 'session'
  | 'replaced';

export interface ReviewOutcome {
  kind: OutcomeKind;
  message: string;
  correlationId: string;
  /** Whether the stored status may differ from the shown one, so the list is read again. */
  reload: boolean;
}

const MESSAGES: Record<OutcomeKind, string> = {
  done: 'Đã lưu. Danh sách đã được tải lại.',
  invalid: 'Lý do từ chối không hợp lệ. Phiên bản chưa thay đổi.',
  self: 'Người soạn hoặc người gửi duyệt không thể tự duyệt phiên bản này.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền cho thao tác này.',
  gone: 'Không tìm thấy phiên bản này. Danh sách đã được tải lại.',
  overlap:
    'Khoảng hiệu lực trùng với một phiên bản đã duyệt của cùng tài khoản. Phiên bản vẫn chờ duyệt.',
  stale: 'Trạng thái phiên bản đã thay đổi. Danh sách đã được tải lại.',
  unknown: 'Chưa rõ kết quả. Danh sách đã được tải lại để xem trạng thái đã lưu.',
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để tiếp tục.',
};

function kindOf(answer: SessionAnswer | null): OutcomeKind {
  if (answer === null) return 'unknown';
  if (answer.outcome === 'replaced') return 'replaced';
  if (answer.outcome === 'expired') return 'session';
  const { status, body } = answer;
  const error = isObject(body) && isObject(body.error) ? body.error : null;
  const code = error && typeof error.code === 'string' ? error.code : null;
  if (status === 200) return isObject(body) && isSettlementPolicy(body.data) ? 'done' : 'unknown';
  if (status === 400) return 'invalid';
  if (status === 403) return code === 'SELF_REVIEW_FORBIDDEN' ? 'self' : 'forbidden';
  if (status === 404) return 'gone';
  if (status === 409) return code === 'EFFECTIVE_RANGE_OVERLAP' ? 'overlap' : 'stale';
  return 'unknown';
}

const NO_RELOAD: OutcomeKind[] = ['invalid', 'self', 'forbidden', 'session', 'replaced'];

/** Maps a review answer (null: no answer arrived) to fixed text; server messages never show. */
export function outcomeOf(
  answer: SessionAnswer | null,
  fallbackCorrelation: string
): ReviewOutcome {
  const kind = kindOf(answer);
  return {
    kind,
    message: MESSAGES[kind],
    correlationId: answer ? correlationOf(answer) : fallbackCorrelation,
    reload: !NO_RELOAD.includes(kind),
  };
}
