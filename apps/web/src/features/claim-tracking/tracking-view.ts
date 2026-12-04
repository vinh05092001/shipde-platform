import type { ClaimAcceptedUnpaid, ClaimTracking, ClaimTrackingEvent } from '@shipde/contracts';
import { formatVietnamTime } from '../exceptions/timestamp';
import type { TrackingKind } from './tracking-api';

/** Integer VND as the screen shows it; the API sends safe integers only (D15). */
export const formatVnd = (amount: number) => `${amount.toLocaleString('vi-VN')} ₫`;

export const STATUS_LABEL: Record<ClaimTracking['claim_status'], string> = {
  DRAFT: 'Bản nháp',
  SUBMITTED: 'Đã gửi, chờ hãng phản hồi',
  IN_REVIEW: 'Hãng đang xem xét',
  ACCEPTED: 'Hãng đã chấp nhận',
  REJECTED: 'Hãng đã từ chối',
  CLOSED: 'Đã đóng',
};

const OUTCOME_LABEL: Record<NonNullable<ClaimTrackingEvent['outcome']>, string> = {
  ACCEPTED_FULL: 'Hãng chấp nhận toàn bộ',
  ACCEPTED_PARTIAL: 'Hãng chấp nhận một phần',
  REJECTED: 'Hãng từ chối',
};

/** "N ngày, từ HH:mm dd/MM/yyyy", or "Chưa có" when the time is null (D17). */
export function agingLine(at: string | null, days: number | null): string {
  if (at === null || days === null) return 'Chưa có';
  return `${days} ngày, từ ${formatVietnamTime(at)}`;
}

/** One recorded step as a title and a detail line, in the order the API returned it (D17). */
export function eventLines(event: ClaimTrackingEvent): { title: string; detail: string } {
  const after = `Trạng thái sau bước: ${STATUS_LABEL[event.claim_status]}.`;
  if (event.kind === 'CARRIER_REFERENCE')
    return {
      title: 'Ghi nhận mã khiếu nại của hãng',
      detail: `${event.carrier_reference}. ${after}`,
    };
  if (event.kind === 'SUPPLEMENT') return { title: 'Gửi bổ sung cho hãng', detail: after };
  // A decoded response always carries an outcome and a total (D15).
  const title = event.outcome ? OUTCOME_LABEL[event.outcome] : 'Phản hồi của hãng';
  const total = formatVnd(event.accepted_amount ?? 0);
  return { title, detail: `Tổng hãng chấp nhận: ${total}. ${after}` };
}

/** The accepted-but-unpaid warning, or null when the claim is not unpaid (D11, D17). */
export function unpaidLine(unpaid: ClaimAcceptedUnpaid | null): string | null {
  if (unpaid === null) return null;
  const since = agingLine(unpaid.accepted_at, unpaid.days);
  const tier =
    unpaid.aging_tier === null ? 'chưa đến mức nhắc đầu tiên' : `mức nhắc ${unpaid.aging_tier}`;
  return `Hãng đã chấp nhận nhưng chưa nhận đủ tiền: ${since}; ${tier}.`;
}

export interface TrackingMessage {
  tone: 'warn' | 'risk';
  title: string;
  detail: string;
  /** The same GET may be sent again from the section. */
  canReload: boolean;
}

/** The message of every outcome but `loaded` and `session` (D16). Server text is never used. */
export const TRACKING_MESSAGES: Record<
  Exclude<TrackingKind, 'loaded' | 'session'>,
  TrackingMessage
> = {
  forbidden: {
    tone: 'risk',
    title: 'Bạn không có quyền xem theo dõi khiếu nại này (403)',
    detail: 'Cần quyền xác minh và gửi khiếu nại cho kho hoặc chi nhánh của vận đơn.',
    canReload: false,
  },
  'not-found': {
    tone: 'risk',
    title: 'Không tìm thấy khiếu nại (404)',
    detail: 'Khiếu nại không tồn tại hoặc nằm ngoài phạm vi bạn được giao.',
    canReload: false,
  },
  replaced: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã được thay bằng một lần đăng nhập khác',
    detail: 'Tải lại trang để xem theo dõi khiếu nại với phiên hiện tại.',
    canReload: false,
  },
  unknown: {
    tone: 'warn',
    title: 'Chưa tải được theo dõi khiếu nại',
    detail:
      'Không có gì thay đổi. Thử tải lại; nếu lỗi lặp lại, gửi mã tra cứu cho bộ phận hỗ trợ.',
    canReload: true,
  },
};
