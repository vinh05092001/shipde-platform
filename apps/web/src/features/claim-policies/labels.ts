import type { ClaimPolicy } from '@shipde/contracts';

export const CARRIER_LABEL: Record<ClaimPolicy['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

export const CATEGORY_LABEL: Record<ClaimPolicy['claim_category'], string> = {
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
  FEE: 'Sai phí',
  COD: 'Sai COD',
};

/** Status text and DESIGN.md badge; only APPROVED versions count toward claim deadlines. */
export const STATUS_BADGE: Record<ClaimPolicy['status'], { label: string; className: string }> = {
  DRAFT: { label: 'Bản nháp', className: 'badge-warn' },
  PENDING_REVIEW: { label: 'Chờ duyệt', className: 'badge-info' },
  APPROVED: { label: 'Đã duyệt', className: 'badge-ok' },
  REJECTED: { label: 'Bị từ chối', className: 'badge-risk' },
};

/** Shown in place of a reviewer while a version has none. */
export const NO_REVIEWER: Record<ClaimPolicy['status'], string> = {
  DRAFT: 'Chưa có. Bản nháp chưa được duyệt nên không dùng để tính hạn khiếu nại.',
  PENDING_REVIEW: 'Chưa có. Bản chờ duyệt chưa dùng để tính hạn khiếu nại.',
  APPROVED: 'Chưa có.',
  REJECTED: 'Chưa có.',
};

export const TRIGGER_LABEL: Record<ClaimPolicy['trigger_event'], string> = {
  PICKED_UP: 'lấy hàng',
  DELIVERED: 'giao thành công',
  RETURN_RECEIVED: 'nhận hàng hoàn',
  STATEMENT_RECEIVED: 'nhận bảng kê',
};

export const EVIDENCE_LABEL: Record<ClaimPolicy['evidence_requirements'][number], string> = {
  PACKING_PHOTO: 'Ảnh đóng gói',
  PACKING_VIDEO: 'Video đóng gói',
  INVOICE: 'Hoá đơn',
  DELIVERY_PROOF: 'Bằng chứng giao hàng',
  RETURN_RECEIPT_PHOTO: 'Ảnh nhận hàng hoàn',
  CARRIER_STATEMENT: 'Bảng kê của hãng',
  CORRESPONDENCE: 'Trao đổi với hãng',
};

/** 2026-12-02 → 02/12/2026; the calendar date is shown as stored, with no time zone shift. */
export function formatDate(value: string): string {
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

const TIMESTAMP = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

/**
 * RFC 3339 allows lowercase `t`/`z` and any fraction length; `Date` only promises the
 * ISO subset, so normalise to upper case and milliseconds before parsing.
 */
export function formatTimestamp(value: string): string {
  const iso = value.toUpperCase().replace(/(\.\d{1,3})\d*/, '$1');
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? value : TIMESTAMP.format(date);
}
