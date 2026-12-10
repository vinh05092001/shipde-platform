import type { SearchResultItem } from '@shipde/contracts';
import {
  ArrowUpRight,
  CircleDollarSign,
  FileSpreadsheet,
  Package,
  TriangleAlert,
  Truck,
} from 'lucide-react';
import { CATEGORY_LABEL as claimTypes } from '@/features/claim-policies/labels';
import { STATUS_LABEL as claimStatuses, formatVnd } from '@/features/claim-tracking/tracking-view';
import {
  CARRIER_LABEL,
  SHIPMENT_STATUS_LABEL,
  STATUS_LABEL as exceptionStatuses,
  TYPE_LABEL as exceptionTypes,
} from '@/features/exceptions/labels';
import { FINDING_STATUS_LABEL, FINDING_TYPE_LABEL } from '@/features/finding-cases/case-labels';
import { SOURCE_LABEL } from '@/features/order-ingestion/labels';
import { StatusBadge, shipmentStatusTone, type StatusTone } from './ui/StatusBadge';

const statuses: Record<string, string> = {
  DRAFT: 'Bản nháp',
  OPEN: 'Đang mở',
  RECONCILED: 'Đã đối soát',
  CLOSED: 'Đã đóng',
  UNDER_REVIEW: 'Đang xem xét',
  PENDING_REVIEW: 'Chờ duyệt',
};
const tones: Record<string, StatusTone> = {
  RECONCILED: 'ok',
  ACCEPTED: 'ok',
  RESCUED: 'ok',
  RESOLVED: 'ok',
  DISPUTED: 'risk',
  REJECTED: 'risk',
  UNRESOLVED: 'risk',
  RETURNING: 'warn',
  IN_REVIEW: 'warn',
  PENDING_REVIEW: 'warn',
  WAITING_CUSTOMER: 'warn',
  WAITING_REATTEMPT: 'warn',
  DRAFT: 'neutral',
  CLOSED: 'neutral',
  MANUAL: 'neutral',
  RETURNED: 'neutral',
};

function lookup(labels: Record<string, string>, value: unknown) {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value] : undefined;
}

function businessCode(value: unknown, internalId: string): string {
  return typeof value === 'string' &&
    value !== internalId &&
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
    ? value
    : '';
}

function isClaim(item: SearchResultItem) {
  return (
    item.type === 'CASE' &&
    (item.metadata?.case_kind === 'CLAIM' || item.url.startsWith('/claims/'))
  );
}

function displayResult(item: SearchResultItem) {
  const meta = item.metadata;
  switch (item.type) {
    case 'ORDER': {
      const recipient = typeof meta?.recipient_name === 'string' ? meta.recipient_name.trim() : '';
      const initials = recipient
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => word[0]);
      return {
        icon: Package,
        title: 'Đơn hàng',
        detail: item.subtitle,
        initials: initials.length > 1 ? initials[0] + initials[initials.length - 1] : initials[0],
        label: item.status === 'MANUAL' ? 'Tạo thủ công' : lookup(SOURCE_LABEL, item.status),
      };
    }
    case 'WAYBILL':
      return {
        icon: Truck,
        title: 'Vận đơn',
        detail: `Đơn gốc: ${businessCode(meta?.order_code, item.id) || 'Chưa có'}`,
        carrier:
          lookup(CARRIER_LABEL, meta?.carrier_code) ??
          (meta?.carrier_code ? 'Hãng vận chuyển khác' : ''),
        label: lookup(SHIPMENT_STATUS_LABEL, item.status),
      };
    case 'BATCH': {
      // The contract carries the statement period in the subtitle only.
      const period = item.subtitle.match(/\b(\d{4})-(\d{2})-(\d{2})\b/g);
      return {
        icon: FileSpreadsheet,
        title: 'Bảng kê đối soát',
        detail:
          period?.length === 2
            ? `Kỳ đối soát: ${period.map((day) => day.split('-').reverse().join('/')).join(' – ')}`
            : 'Chưa có kỳ đối soát',
        label: lookup(statuses, item.status),
      };
    }
    case 'CASE': {
      const claim = isClaim(item);
      const kind = claim
        ? lookup(claimTypes, meta?.claim_type)
        : lookup(exceptionTypes, meta?.exception_type);
      const title = claim ? 'Hồ sơ khiếu nại' : 'Ngoại lệ giao hàng';
      return {
        icon: TriangleAlert,
        title: kind ? `${title} · ${kind}` : title,
        detail: claim ? 'Mã khiếu nại của hãng' : 'Vận đơn',
        detailCode: true,
        label: lookup(claim ? claimStatuses : exceptionStatuses, item.status),
      };
    }
    case 'TRANSACTION': {
      const kind = lookup(FINDING_TYPE_LABEL, meta?.discrepancy_type);
      const amount =
        typeof meta?.amount === 'string' && /^-?\d+$/.test(meta.amount) ? Number(meta.amount) : NaN;
      return {
        icon: CircleDollarSign,
        title: kind ? `Lệch đối soát · ${kind}` : 'Lệch đối soát',
        detail: 'Vận đơn',
        detailCode: true,
        amount: Number.isSafeInteger(amount) ? formatVnd(amount) : undefined,
        label: lookup(FINDING_STATUS_LABEL, item.status),
      };
    }
    default:
      return { icon: Package, title: 'Hồ sơ', detail: '', label: undefined };
  }
}

export function SearchResultOption({
  item,
  selected,
  id,
  onOpen,
  onHighlight,
}: {
  item: SearchResultItem;
  selected: boolean;
  id: string;
  onOpen: () => void;
  onHighlight: () => void;
}) {
  const {
    icon: Icon,
    title,
    detail,
    detailCode,
    label,
    carrier,
    amount,
    initials,
  } = displayResult(item);
  const claim = isClaim(item);
  const ticket = item.metadata?.carrier_ticket;
  let code = '';
  if (claim) {
    const carrierTicket = typeof ticket === 'string' ? ticket.trim() : '';
    if (carrierTicket.toLowerCase() !== item.id.toLowerCase()) code = carrierTicket;
  } else if (
    item.code !== item.id &&
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(item.code)
  ) {
    code = item.code;
  }
  const name = [title, code].filter(Boolean).join(' ');
  const tone =
    item.type === 'WAYBILL' ? shipmentStatusTone(item.status) : (tones[item.status] ?? 'info');
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      id={id}
      data-testid={`search-item-${item.id}`}
      onClick={onOpen}
      onMouseEnter={onHighlight}
      className={`flex w-full flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-left sm:flex-nowrap ${selected ? 'bg-(--surface-brand)' : 'bg-(--bg-card) hover:bg-(--bg-subtle)'}`}
    >
      <span className="hidden size-9 shrink-0 items-center justify-center rounded-lg bg-(--bg-subtle) text-(--text-secondary) sm:flex">
        {initials ? (
          <span aria-hidden="true" className="font-semibold uppercase">
            {initials}
          </span>
        ) : (
          <Icon size={18} aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 basis-full sm:flex-1">
        <span className="block truncate font-semibold" title={name}>
          {title}
          {!detailCode && code && (
            <>
              {' '}
              <span className="font-mono">{code}</span>
            </>
          )}
        </span>
        <span
          className="block truncate text-sm text-(--text-muted)"
          title={detailCode ? `${detail}: ${code || 'Chưa có'}` : detail}
        >
          {detail}
          {detailCode && (
            <>
              : <span className="font-mono">{code || 'Chưa có'}</span>
            </>
          )}
        </span>
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none sm:justify-end">
        {carrier && (
          <span className="inline-flex items-center gap-1 rounded-full bg-(--bg-subtle) px-2 py-1 text-xs">
            <Truck size={14} aria-hidden="true" />
            {carrier}
          </span>
        )}
        {amount && (
          <span className="text-right font-medium tabular-nums" title="Số tiền lệch">
            {amount}
          </span>
        )}
        {label ? (
          <StatusBadge
            tone={tone}
            label={label}
            className={`rounded-full! ${tone === 'info' ? 'bg-teal-50! text-teal-800! border-teal-200!' : ''}`}
          />
        ) : (
          <span className="text-xs text-(--text-muted)">Chưa rõ trạng thái</span>
        )}
      </span>
      <span
        role="img"
        aria-label={`Mở ${name}`}
        title={`Mở ${name}`}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-(--border-strong) bg-(--bg-card) text-(--text-secondary)"
      >
        <ArrowUpRight aria-hidden="true" size={16} />
      </span>
    </button>
  );
}
