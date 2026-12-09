import { CircleCheck, CircleSlash, PauseCircle, ShieldAlert } from 'lucide-react';
import type { ShopLifecycleReason, ShopLifecycleState } from '@shipde/contracts';

/** FEAT-ADM-05: labels and tones shared by the admin pages and the shop console banner. */
export const LIFECYCLE_STATES: readonly ShopLifecycleState[] = [
  'ACTIVE',
  'RESTRICTED',
  'SUSPENDED',
  'CLOSED',
];

export const LIFECYCLE_LABEL: Record<ShopLifecycleState, string> = {
  ACTIVE: 'Hoạt động',
  RESTRICTED: 'Hạn chế',
  SUSPENDED: 'Tạm khóa',
  CLOSED: 'Đã đóng',
};

const TONE: Record<ShopLifecycleState, string> = {
  ACTIVE: 'badge-ok',
  RESTRICTED: 'badge-warn',
  SUSPENDED: 'badge-warn',
  CLOSED: 'badge-risk',
};

const ICON = {
  ACTIVE: CircleCheck,
  RESTRICTED: ShieldAlert,
  SUSPENDED: PauseCircle,
  CLOSED: CircleSlash,
} as const;

export const REASON_LABEL: Record<ShopLifecycleReason, string> = {
  NON_PAYMENT: 'Chưa thanh toán',
  ABUSE: 'Vi phạm chính sách',
  SHOP_REQUEST: 'Shop yêu cầu',
  PLATFORM_REVIEW: 'Rà soát của nền tảng',
  REOPEN: 'Mở lại',
};

/** REOPEN only returns a shop to ACTIVE; ACTIVE never takes a blocking reason. */
export function reasonsFor(state: ShopLifecycleState): ShopLifecycleReason[] {
  return state === 'ACTIVE'
    ? ['REOPEN', 'SHOP_REQUEST', 'PLATFORM_REVIEW']
    : ['NON_PAYMENT', 'ABUSE', 'SHOP_REQUEST', 'PLATFORM_REVIEW'];
}

export function isLifecycleState(value: unknown): value is ShopLifecycleState {
  return typeof value === 'string' && (LIFECYCLE_STATES as readonly string[]).includes(value);
}

/** The state from the lifecycle field, or else from the lower-case legacy status mirror. */
export function stateOf(lifecycle: unknown, status?: unknown): ShopLifecycleState | null {
  if (isLifecycleState(lifecycle)) return lifecycle;
  const legacy = typeof status === 'string' ? status.trim().toUpperCase() : '';
  return isLifecycleState(legacy) ? legacy : null;
}

export function LifecycleBadge({ state }: { state: ShopLifecycleState }) {
  const Icon = ICON[state];
  return (
    <span
      data-lifecycle={state}
      className={`${TONE[state]} inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold`}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      {LIFECYCLE_LABEL[state]}
    </span>
  );
}

const BANNER: Record<Exclude<ShopLifecycleState, 'ACTIVE'>, [string, string]> = {
  RESTRICTED: [
    'Cửa hàng đang bị hạn chế',
    'Bạn chưa thể tạo đơn, báo giá hay hẹn lấy hàng mới. Tra cứu, đối soát và xuất dữ liệu vẫn dùng được.',
  ],
  SUSPENDED: [
    'Cửa hàng đang tạm khóa',
    'Bạn chưa thể tạo đơn, báo giá hay hẹn lấy hàng mới. Tra cứu, đối soát và xuất dữ liệu vẫn dùng được.',
  ],
  CLOSED: ['Cửa hàng đã đóng', 'Chỉ chủ cửa hàng còn xem và xuất được dữ liệu.'],
};

/** Shop console banner (D2): shown for every state except ACTIVE; it cannot be dismissed. */
export function ShopLifecycleBanner({ state }: { state: ShopLifecycleState | null | undefined }) {
  if (!state || state === 'ACTIVE') return null;
  const [title, body] = BANNER[state];
  const Icon = ICON[state];
  const risk = state === 'CLOSED';
  return (
    <section
      role="status"
      aria-label="Trạng thái cửa hàng"
      data-lifecycle-banner={state}
      className={`m-4 flex items-start gap-3 rounded-xl border p-4 text-sm ${
        risk
          ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
          : 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)'
      }`}
    >
      <Icon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
      <div>
        <p className="font-semibold">{title}</p>
        <p>{body} Liên hệ CSKH Ship Dễ để được hỗ trợ.</p>
      </div>
    </section>
  );
}
