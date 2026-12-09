import { ForbiddenException } from '@nestjs/common';

/** FEAT-ADM-05 D1: the platform-controlled shop lifecycle. */
export const SHOP_LIFECYCLE_STATES = ['ACTIVE', 'RESTRICTED', 'SUSPENDED', 'CLOSED'] as const;
export type ShopLifecycle = (typeof SHOP_LIFECYCLE_STATES)[number];
export const SHOP_LIFECYCLE_REASONS = [
  'NON_PAYMENT',
  'ABUSE',
  'SHOP_REQUEST',
  'PLATFORM_REVIEW',
  'REOPEN',
] as const;
export type ShopLifecycleReason = (typeof SHOP_LIFECYCLE_REASONS)[number];

const refuse = (code: string, message: string) =>
  new ForbiddenException({
    error: { code, message, retryable: false, next_action: 'Liên hệ CSKH Ship Dễ để được hỗ trợ' },
  });

const NEW_WORK_MESSAGE: Record<Exclude<ShopLifecycle, 'ACTIVE'>, [string, string]> = {
  RESTRICTED: [
    'SHOP_RESTRICTED',
    'Cửa hàng đang bị hạn chế nên chưa thể tạo đơn, báo giá hay hẹn lấy hàng mới. Tra cứu, đối soát và xuất dữ liệu vẫn dùng được.',
  ],
  SUSPENDED: [
    'SHOP_RESTRICTED',
    'Cửa hàng đang bị tạm ngưng nên chưa thể tạo đơn, báo giá hay hẹn lấy hàng mới. Tra cứu, đối soát và xuất dữ liệu vẫn dùng được.',
  ],
  CLOSED: ['SHOP_CLOSED', 'Cửa hàng đã đóng. Chỉ chủ cửa hàng còn xem và xuất được dữ liệu.'],
};

/**
 * The one "new work" rule (D1): shipment create, update and cancel, bulk create, source-order
 * imports, quotes and pickups. ACTIVE (and a missing row, which the route itself refuses) passes.
 */
export function newWorkRefusal(state: unknown): ForbiddenException | null {
  if (state === 'RESTRICTED' || state === 'SUSPENDED' || state === 'CLOSED') {
    const [code, message] = NEW_WORK_MESSAGE[state];
    return refuse(code, message);
  }
  return null;
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Writes an owner of a CLOSED shop keeps: its own sign-in and sessions, and data export. */
const CLOSED_OWNER_WRITES = [
  /^\/(api\/v1\/)?auth\//i,
  /^\/api\/v1\/sessions(\/|$)/i,
  /^\/(api\/v1\/)?exports\/?$/i,
];

/**
 * D1 CLOSED: only the owner keeps a session, and only for reads, export and its own sign-in and
 * sessions. Every other shop user is refused on every route except logout.
 */
export function closedShopRefusal(
  state: unknown,
  role: unknown,
  method: string,
  path: string,
  currentSessionId: string
): ForbiddenException | null {
  if (state !== 'CLOSED') return null;
  const pathname = path.toLowerCase().replace(/\/$/, '');
  if (
    (method === 'POST' && (pathname === '/auth/logout' || pathname === '/api/v1/auth/logout')) ||
    (method === 'GET' && pathname === '/api/v1/sessions') ||
    (method === 'DELETE' && currentSessionId && pathname === `/api/v1/sessions/${currentSessionId}`)
  )
    return null;
  if (role !== 'OWNER')
    return refuse('SHOP_CLOSED', 'Cửa hàng đã đóng. Chỉ chủ cửa hàng còn đăng nhập được.');
  if (READ_METHODS.has(method.toUpperCase())) return null;
  if (CLOSED_OWNER_WRITES.some((rule) => rule.test(path))) return null;
  return refuse('SHOP_CLOSED', NEW_WORK_MESSAGE.CLOSED[1]);
}
