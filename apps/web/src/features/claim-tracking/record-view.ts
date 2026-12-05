import type { ClaimTracking } from '@shipde/contracts';
import type { RecordKind, RecordOutcome, StepCommand } from './record-step-api';

export type StepKind = StepCommand['kind'];

/** The steps D3 allows for the status the section shows, in the order they happen (D18). */
export function offeredSteps(tracking: ClaimTracking): StepKind[] {
  const { claim_status: status, carrier_reference: reference } = tracking;
  const steps: StepKind[] = [];
  if (status === 'SUBMITTED' && reference === null) steps.push('CARRIER_REFERENCE');
  if (
    (status === 'SUBMITTED' || status === 'IN_REVIEW') &&
    reference !== null &&
    tracking.requested_amount > 0
  )
    steps.push('CARRIER_RESPONSE');
  const partial = status === 'ACCEPTED' && tracking.accepted_amount < tracking.requested_amount;
  if (status === 'REJECTED' || partial) steps.push('SUPPLEMENT');
  return steps;
}

export const STEP_LABEL: Record<StepKind, string> = {
  CARRIER_REFERENCE: 'Ghi mã khiếu nại của hãng',
  CARRIER_RESPONSE: 'Ghi phản hồi của hãng',
  SUPPLEMENT: 'Ghi nhận gửi bổ sung',
};

/** What the confirm dialog holds before it becomes a command. */
export interface StepDraft {
  kind: StepKind;
  reference: string;
  outcome: 'ACCEPTED_FULL' | 'ACCEPTED_PARTIAL' | 'REJECTED';
  amount: string;
}

/** D2's carrier reference pattern, the same one the API checks. */
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;

/**
 * The closed body for `draft` (D2, D18), or the reason nothing may be sent. A partial total is a
 * positive whole VND figure below the requested amount; the API stays the authority.
 */
export function draftCommand(
  draft: StepDraft,
  requested: number
): { command: StepCommand } | { error: string } {
  if (draft.kind === 'SUPPLEMENT') return { command: { kind: 'SUPPLEMENT' } };
  if (draft.kind === 'CARRIER_REFERENCE') {
    const reference = draft.reference.trim();
    if (!REFERENCE.test(reference))
      return {
        error:
          'Mã của hãng gồm 1–64 chữ cái, chữ số hoặc . _ / -, bắt đầu bằng chữ cái hoặc chữ số.',
      };
    return { command: { kind: 'CARRIER_REFERENCE', carrier_reference: reference } };
  }
  if (draft.outcome !== 'ACCEPTED_PARTIAL')
    return { command: { kind: 'CARRIER_RESPONSE', outcome: draft.outcome } };
  const text = draft.amount.trim();
  const amount = /^[0-9]{1,16}$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount >= requested)
    return {
      error:
        'Số tiền hãng chấp nhận một phần phải là số nguyên VND lớn hơn 0 và nhỏ hơn số tiền yêu cầu.',
    };
  return {
    command: { kind: 'CARRIER_RESPONSE', outcome: 'ACCEPTED_PARTIAL', accepted_amount: amount },
  };
}

/** What the section holds: the key and command kept until a settled answer (D19). */
export interface RecordState {
  key: string | null;
  command: StepCommand | null;
  sending: boolean;
  outcome: RecordOutcome | null;
  /** Counts requests sent, so a dialog closes for good once its own request settled. */
  attempt: number;
}

export const RECORD_IDLE: RecordState = Object.freeze({
  key: null,
  command: null,
  sending: false,
  outcome: null,
  attempt: 0,
});

/** The state after an answer: the key and command survive only an unknown outcome (D19). */
export function afterRecordAnswer(state: RecordState, outcome: RecordOutcome): RecordState {
  const keep = outcome.kind === 'unknown';
  return {
    key: keep ? state.key : null,
    command: keep ? state.command : null,
    sending: false,
    outcome,
    attempt: state.attempt,
  };
}

const LOCKED: ReadonlySet<RecordKind> = new Set(['forbidden', 'not-found', 'replaced']);

/** No new step may be started: locked, or a key is held for a retry (D19, D20). */
export const recordLocked = (state: RecordState) =>
  state.sending || state.key !== null || (!!state.outcome && LOCKED.has(state.outcome.kind));

/** Answers after which the timeline is re-read: the claim may differ from what is shown (D20). */
export const REREAD: ReadonlySet<RecordKind> = new Set([
  'recorded',
  'reference-set',
  'reference-required',
  'incomplete',
  'decrease',
  'state',
  'key-conflict',
  'out-of-range',
]);

/** Tone, title and detail of every outcome but `session` (D20). Server text is never used. */
export const RECORD_MESSAGES: Record<
  Exclude<RecordKind, 'session'>,
  ['ok' | 'warn' | 'risk', string, string]
> = {
  recorded: ['ok', 'Đã ghi nhận bước', 'Theo dõi bên dưới đã được tải lại.'],
  'reference-set': [
    'risk',
    'Khiếu nại đã có mã của hãng',
    'Mã của hãng chỉ ghi một lần. Khiếu nại không thay đổi.',
  ],
  'reference-required': [
    'risk',
    'Cần ghi mã khiếu nại của hãng trước',
    'Ghi mã của hãng rồi mới ghi phản hồi. Khiếu nại không thay đổi.',
  ],
  incomplete: [
    'risk',
    'Khiếu nại chưa có số tiền yêu cầu',
    'Cần số tiền yêu cầu bồi thường trước khi ghi phản hồi. Khiếu nại không thay đổi.',
  ],
  decrease: [
    'risk',
    'Không thể giảm số tiền hãng đã chấp nhận',
    'Hãng đã chấp nhận một số tiền cao hơn trước đó. Ghi lại tổng hãng chấp nhận không thấp hơn số đó. Khiếu nại không thay đổi.',
  ],
  state: [
    'risk',
    'Trạng thái khiếu nại không cho phép bước này',
    'Khiếu nại có thể đã thay đổi. Theo dõi đã được tải lại; khiếu nại không thay đổi.',
  ],
  'key-conflict': [
    'risk',
    'Yêu cầu trùng mã với một yêu cầu khác',
    'Không ghi nhận gì. Theo dõi đã được tải lại; kiểm tra rồi ghi lại nếu cần.',
  ],
  'out-of-range': [
    'risk',
    'Số tiền chấp nhận một phần không hợp lệ',
    'Tổng chấp nhận một phần phải nhỏ hơn số tiền yêu cầu. Khiếu nại không thay đổi.',
  ],
  rejected: [
    'risk',
    'Yêu cầu ghi nhận không hợp lệ',
    'Hệ thống từ chối yêu cầu nên khiếu nại không thay đổi. Tải lại trang rồi thử lại.',
  ],
  forbidden: [
    'risk',
    'Bạn không có quyền ghi nhận bước cho khiếu nại này (403)',
    'Cần quyền xác minh và gửi khiếu nại cho kho hoặc chi nhánh của vận đơn.',
  ],
  'not-found': [
    'risk',
    'Không tìm thấy khiếu nại (404)',
    'Khiếu nại không tồn tại hoặc nằm ngoài phạm vi bạn được giao.',
  ],
  replaced: [
    'warn',
    'Phiên đăng nhập đã được thay bằng một lần đăng nhập khác',
    'Tải lại trang để tiếp tục.',
  ],
  unknown: [
    'warn',
    'Chưa rõ kết quả ghi nhận',
    'Bước này có thể đã được ghi nhận. Nút Thử lại gửi đúng yêu cầu này với cùng mã, nên bước không bị ghi hai lần.',
  ],
};

/** Added to `replaced` when the request may have gone out (D20). */
export const REPLACED_SENT = 'Yêu cầu có thể đã được gửi: xem lại theo dõi trước khi ghi lại.';
