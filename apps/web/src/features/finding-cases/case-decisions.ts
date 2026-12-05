import type { FindingCase } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionOwner,
} from '../claim-policies/session-request';
import { CASE_STATE_LABEL } from './case-labels';
import { codeOf, outcomeOf, type CaseKind } from './finding-case-api';

export type CaseState = FindingCase['status'];
export interface Decision {
  from: CaseState;
  to: CaseState;
}

/**
 * FEAT-CAS-03 D2, for display only (D9): the decided edges leaving each state. The API still
 * decides every edge; the recovery edges follow recorded installments (A2) and are never offered.
 */
const EDGES: Partial<Record<CaseState, readonly CaseState[]>> = {
  SUSPECTED: ['INTERNALLY_VERIFIED', 'NEEDS_DATA', 'DISMISSED'],
  NEEDS_DATA: ['SUSPECTED'],
  INTERNALLY_VERIFIED: ['READY_TO_SUBMIT'],
  READY_TO_SUBMIT: ['SUBMITTED'],
  SUBMITTED: ['CARRIER_ACCEPTED_FULL', 'CARRIER_ACCEPTED_PARTIAL', 'CARRIER_REJECTED'],
  CARRIER_ACCEPTED_FULL: ['ACCEPTED_UNPAID'],
  CARRIER_ACCEPTED_PARTIAL: ['SUPPLEMENTING', 'ACCEPTED_UNPAID'],
  CARRIER_REJECTED: ['SUPPLEMENTING', 'CLOSED_UNRECOVERED'],
  SUPPLEMENTING: ['SUBMITTED'],
};

/** The action that moves a case into each decided state. */
const ACTION_LABEL: Partial<Record<CaseState, string>> = {
  INTERNALLY_VERIFIED: 'Xác minh nội bộ',
  NEEDS_DATA: 'Cần bổ sung dữ liệu',
  DISMISSED: 'Loại bỏ',
  SUSPECTED: 'Đã đủ dữ liệu, xem xét lại',
  READY_TO_SUBMIT: 'Sẵn sàng gửi hãng',
  SUBMITTED: 'Đánh dấu đã gửi hãng',
  CARRIER_ACCEPTED_FULL: 'Hãng chấp nhận toàn bộ',
  CARRIER_ACCEPTED_PARTIAL: 'Hãng chấp nhận một phần',
  CARRIER_REJECTED: 'Hãng từ chối',
  ACCEPTED_UNPAID: 'Ghi nhận chấp nhận, chờ hãng trả',
  SUPPLEMENTING: 'Gửi bổ sung',
  CLOSED_UNRECOVERED: 'Đóng, không thu hồi',
};

const CLOSED: ReadonlySet<CaseState> = new Set([
  'DISMISSED',
  'CLOSED_UNRECOVERED',
  'CLOSED_RECOVERED',
]);

/** The actions offered for a case in `from` (D9, AC-CAS-03-08). */
export const decisionsFrom = (from: CaseState) =>
  (EDGES[from] ?? []).map((to) => ({ to, label: ACTION_LABEL[to] ?? CASE_STATE_LABEL[to] }));

/** Why a state offers no action (D9): a closed case, or one waiting for recovery installments. */
export const noDecisionReason = (state: CaseState) =>
  CLOSED.has(state)
    ? 'Hồ sơ đã đóng; không còn quyết định nào để ghi.'
    : 'Bước tiếp theo đi theo các khoản thu hồi được ghi nhận, chưa có trên màn hình này.';

/**
 * Every outcome of one decision (D11–D13): `stale` is 409 CASE_STATE_CHANGED, `not-allowed` is 409
 * TRANSITION_NOT_ALLOWED; the rest mean what they mean for a case read (FEAT-CAS-01 D12, D13).
 */
export type DecisionKind = Exclude<CaseKind, 'not-opened' | 'conflict'> | 'stale' | 'not-allowed';
export interface DecisionOutcome {
  kind: DecisionKind;
  correlationId: string;
  findingCase?: FindingCase;
}

const CONFLICT: Record<string, DecisionKind> = {
  CASE_STATE_CHANGED: 'stale',
  TRANSITION_NOT_ALLOWED: 'not-allowed',
};

/** The outcome of one answer: only a 200 with this finding's case in `to` is a recorded decision. */
export function decisionOutcomeOf(
  answer: Parameters<typeof outcomeOf>[0],
  findingId: string,
  to: CaseState,
  fallback: string
): DecisionOutcome {
  const base = outcomeOf(answer, findingId, fallback);
  const { correlationId } = base;
  switch (base.kind) {
    case 'case':
      return !base.created && base.findingCase?.status === to
        ? { kind: 'case', correlationId, findingCase: base.findingCase }
        : { kind: 'unknown', correlationId };
    case 'conflict':
      return { kind: CONFLICT[codeOf(answer.body)] ?? 'unknown', correlationId };
    case 'not-opened':
      return { kind: 'not-found', correlationId };
    default:
      return { kind: base.kind, correlationId };
  }
}

const transitionsPath = (findingId: string) =>
  `/api/v1/findings/${encodeURIComponent(findingId)}/case/transitions`;

/** One `transitionFindingCase` with exactly `{ from, to }` (D10). Never throws but on abort. */
export async function requestDecision(
  owner: SessionOwner | null,
  findingId: string,
  { from, to }: Decision,
  signal: AbortSignal
): Promise<DecisionOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const body = JSON.stringify({ from, to });
    const answer = await sessionRequest(owner, transitionsPath(findingId), {
      method: 'POST',
      body,
      signal,
    });
    return decisionOutcomeOf(answer, findingId, to, fallback);
  } catch (error) {
    if (signal.aborted) throw error;
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

export type Tone = 'ok' | 'warn' | 'risk';

/** The notice of a decision outcome (D11–D13); none for outcomes the panel itself shows. */
export function decisionNotice(
  outcome: DecisionOutcome,
  to: CaseState
): [tone: Tone, title: string, detail: string] | null {
  const reread =
    'Không có gì được ghi. Hồ sơ đã được tải lại; xem trạng thái hiện tại rồi quyết định lại.';
  switch (outcome.kind) {
    case 'case':
      return ['ok', 'Đã ghi quyết định', `Hồ sơ chuyển sang ${CASE_STATE_LABEL[to]}.`];
    case 'stale':
      return ['warn', 'Hồ sơ đã đổi trạng thái trước khi quyết định được ghi (409)', reread];
    case 'not-allowed':
      return ['warn', 'Bước này không được phép từ trạng thái của hồ sơ (409)', reread];
    case 'forbidden':
      return [
        'risk',
        'Tài khoản này không có quyền ghi quyết định của hồ sơ (403)',
        'Cần quyền xác minh và gửi yêu cầu bồi thường. Không có gì được ghi.',
      ];
    case 'not-found':
      return [
        'risk',
        'Không tìm thấy hồ sơ để ghi quyết định (404)',
        'Hồ sơ nằm ngoài chi nhánh, kho bạn được giao để ghi, hoặc không còn tồn tại. Không có gì được ghi.',
      ];
    case 'rejected':
      return [
        'risk',
        'Yêu cầu ghi quyết định không hợp lệ (400)',
        'Không có gì được ghi. Tải lại trang rồi thử lại.',
      ];
    case 'unknown':
      return [
        'warn',
        'Chưa rõ quyết định đã được ghi hay chưa',
        'Thử lại là an toàn: gửi lại cùng quyết định không ghi hai lần.',
      ];
    default:
      return null; // session and replaced: the panel signs out or shows the replaced state.
  }
}
