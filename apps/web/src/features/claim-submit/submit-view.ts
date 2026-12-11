import { capabilityOffMessage } from '@/features/shop-entitlements/capability-off';
import type { SubmitKind, SubmitOutcome } from './submit-claim-api';

/** What the claim screen holds: the key kept until a settled answer (D11) and the last outcome. */
export interface SubmitState {
  key: string | null;
  sending: boolean;
  outcome: SubmitOutcome | null;
}

export const IDLE: SubmitState = Object.freeze({ key: null, sending: false, outcome: null });

/** Outcomes after which the same key must be kept for a retry: the claim may be recorded. */
const UNSETTLED: ReadonlySet<SubmitKind> = new Set(['unknown']);

/** The state after an answer: the key survives only an unknown outcome (D11). */
export function afterAnswer(state: SubmitState, outcome: SubmitOutcome): SubmitState {
  return { key: UNSETTLED.has(outcome.kind) ? state.key : null, sending: false, outcome };
}

export interface SubmitView {
  /** The confirm dialog may be opened (no settled, locked or replaced outcome). */
  canConfirm: boolean;
  /** The held key is resent by the retry action. */
  canRetry: boolean;
  tone: 'ok' | 'warn' | 'risk' | null;
  title: string | null;
  detail: string | null;
}

const MESSAGES: Record<Exclude<SubmitKind, 'session'>, [SubmitView['tone'], string, string]> = {
  submitted: [
    'ok',
    'Đã ghi nhận khiếu nại là đã gửi',
    'Ship Dễ chưa gửi gì cho hãng vận chuyển. Hãy nộp khiếu nại này cho hãng theo cách thủ công.',
  ],
  already: [
    'warn',
    'Khiếu nại này đã được gửi hoặc không còn là bản nháp',
    'Không gửi lại. Tải lại trang để xem trạng thái hiện tại.',
  ],
  expired: [
    'risk',
    'Đã quá hạn khiếu nại',
    'Hạn khiếu nại với hãng đã qua nên Ship Dễ không ghi nhận lần gửi này.',
  ],
  'deadline-unset': [
    'risk',
    'Chưa xác định hạn khiếu nại',
    'Ghi nhận hạn khiếu nại theo chính sách đã duyệt trước khi gửi hồ sơ.',
  ],
  incomplete: [
    'risk',
    'Khiếu nại chưa có số tiền yêu cầu',
    'Cần nhập số tiền yêu cầu bồi thường trước khi gửi. Khiếu nại không thay đổi.',
  ],
  policy: [
    'risk',
    'Chưa có chính sách khiếu nại đã duyệt áp dụng',
    'Cần một phiên bản chính sách khiếu nại đã duyệt của hãng cho loại khiếu nại này trước khi gửi. Khiếu nại không thay đổi.',
  ],
  evidence: [
    'risk',
    'Khiếu nại còn thiếu chứng cứ bắt buộc',
    'Xem danh sách chứng cứ của khiếu nại và bổ sung các mục chính sách yêu cầu trước khi gửi. Khiếu nại không thay đổi.',
  ],
  rejected: [
    'risk',
    'Yêu cầu gửi không hợp lệ',
    'Hệ thống từ chối yêu cầu nên khiếu nại không thay đổi. Tải lại trang rồi thử lại.',
  ],
  forbidden: [
    'risk',
    'Bạn không có quyền gửi khiếu nại này',
    'Cần quyền xác minh và gửi khiếu nại cho kho hoặc chi nhánh của vận đơn.',
  ],
  'capability-off': ['warn', 'Tính năng gửi khiếu nại đang tắt', capabilityOffMessage('CLAIMS')],
  'not-found': [
    'risk',
    'Không tìm thấy khiếu nại',
    'Khiếu nại không tồn tại hoặc nằm ngoài phạm vi bạn được giao.',
  ],
  replaced: [
    'warn',
    'Phiên đăng nhập đã được thay bằng một lần đăng nhập khác',
    'Tải lại trang để tiếp tục. Kiểm tra trạng thái khiếu nại trước khi gửi lại.',
  ],
  unknown: [
    'warn',
    'Chưa rõ kết quả gửi khiếu nại',
    'Khiếu nại có thể đã được ghi nhận. Nút Thử lại gửi đúng yêu cầu này với cùng mã, nên khiếu nại không bị gửi hai lần.',
  ],
};

const LOCKED: ReadonlySet<SubmitKind> = new Set([
  'forbidden',
  'capability-off',
  'not-found',
  'replaced',
]);
const SETTLED: ReadonlySet<SubmitKind> = new Set([
  'submitted',
  'already',
  'expired',
  'deadline-unset',
  'incomplete',
  'policy',
  'evidence',
]);

/** Every message and action of the section, from the state alone (D12). */
export function submitView(state: SubmitState): SubmitView {
  const kind = state.outcome?.kind;
  if (!kind || kind === 'session') {
    return { canConfirm: !state.sending, canRetry: false, tone: null, title: null, detail: null };
  }
  const [tone, title, detail] = MESSAGES[kind];
  const open = !LOCKED.has(kind) && !SETTLED.has(kind);
  return {
    canConfirm: open && !state.sending && state.key === null,
    canRetry: kind === 'unknown' && state.key !== null && !state.sending,
    tone,
    title,
    detail,
  };
}
