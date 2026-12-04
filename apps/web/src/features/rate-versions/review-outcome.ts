import type { RateVersion } from '@shipde/contracts';
import { isObject } from '@/features/claim-policies/claim-policies-api';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { actionsFor, type ReviewAccess } from '@/features/settlement-policies/review-rules';
import { correlationOf } from '@/features/settlement-policies/settlement-policies-api';
import { decodeVersionBody } from './rate-versions-api';

/**
 * Which actions the version offers (D11), with the settlement tab's rules. Ids are compared
 * case-insensitively, as the API's maker-checker check (D2) does.
 */
export function versionActions(version: RateVersion, access: ReviewAccess, userId: string | null) {
  return actionsFor(
    {
      status: version.status,
      created_by: version.created_by.toLowerCase(),
      submitted_by: version.submitted_by?.toLowerCase() ?? null,
    },
    access,
    userId?.toLowerCase() ?? null
  );
}

export type OutcomeKind =
  | 'done'
  | 'invalid'
  | 'self'
  | 'forbidden'
  | 'gone'
  | 'catalog'
  | 'examples'
  | 'stale'
  | 'unknown'
  | 'session'
  | 'replaced';

export interface ReviewOutcome {
  kind: OutcomeKind;
  message: string;
  correlationId: string;
  /** The stored version from a 200, shown at once. */
  version: RateVersion | null;
  /** Whether the stored status may differ from the shown one, so the version is read again. */
  reload: boolean;
}

const MESSAGES: Record<OutcomeKind, string> = {
  done: 'Đã lưu. Trạng thái bên dưới là trạng thái đã lưu.',
  invalid: 'Lý do từ chối không hợp lệ. Phiên bản chưa thay đổi.',
  self: 'Người soạn hoặc người gửi duyệt không thể tự duyệt phiên bản này.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền cho thao tác này.',
  gone: 'Không tìm thấy phiên bản này nữa. Đã tải lại.',
  catalog:
    'Mã dịch vụ của phiên bản không có trong danh mục dịch vụ đang dùng của hãng. Phiên bản vẫn chờ duyệt; hãy từ chối để người soạn tạo phiên bản mới.',
  examples:
    'Có ví dụ kiểm thử của phiên bản cho kết quả khác với giá trị mong đợi. Phiên bản vẫn chờ duyệt.',
  stale: 'Trạng thái phiên bản đã thay đổi. Đã tải lại trạng thái đã lưu.',
  unknown: 'Chưa rõ kết quả. Đã tải lại để xem trạng thái đã lưu.',
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để tiếp tục.',
};

const CONFLICTS: Record<string, OutcomeKind> = {
  SERVICE_NOT_IN_CATALOG: 'catalog',
  RATE_EXAMPLES_FAILED: 'examples',
};

function kindOf(answer: SessionAnswer | null): OutcomeKind {
  if (answer === null) return 'unknown';
  if (answer.outcome === 'replaced') return 'replaced';
  if (answer.outcome === 'expired') return 'session';
  const { status, body } = answer;
  const error = isObject(body) && isObject(body.error) ? body.error : null;
  const code = error && typeof error.code === 'string' ? error.code : '';
  if (status === 200) return decodeVersionBody(body) ? 'done' : 'unknown';
  if (status === 400) return 'invalid';
  if (status === 403) return code === 'SELF_REVIEW_FORBIDDEN' ? 'self' : 'forbidden';
  if (status === 404) return 'gone';
  if (status === 409) return Object.hasOwn(CONFLICTS, code) ? CONFLICTS[code] : 'stale';
  return 'unknown';
}

const NO_RELOAD: OutcomeKind[] = ['done', 'invalid', 'self', 'forbidden', 'session', 'replaced'];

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
    version: kind === 'done' && answer ? decodeVersionBody(answer.body) : null,
    reload: !NO_RELOAD.includes(kind),
  };
}
