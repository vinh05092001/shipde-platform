import type {
  NormalizedQuoteFeeComponent,
  NormalizedQuoteOption,
  NormalizedQuotePickupWindow,
  NormalizedQuoteSla,
  NormalizedQuoteVat,
} from '@shipde/contracts';
import { formatTimestamp } from '@/features/cod-ledger/labels';

export type {
  NormalizedQuoteFeeComponent,
  NormalizedQuoteOption,
  NormalizedQuotePickupWindow,
  NormalizedQuoteSla,
  NormalizedQuoteVat,
};

export const MAX_QUOTE_FEE_VND = 1_000_000_000;
export const PLATFORM_QUOTE_TTL_MS = 15 * 60_000;
export const MAX_QUOTE_TTL_MS = 24 * 60 * 60_000;
const MAX_FEE_LINES = 16;
const MAX_SLA_DAYS = 60;
const SERVICE_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;

const STRICT_DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

interface CatalogFeeMeta {
  readonly order: number;
  readonly category: NormalizedQuoteFeeComponent['category'];
  readonly vat_applicable: boolean;
  readonly label: string;
}

const FEE_CATALOG = new Map<NormalizedQuoteFeeComponent['code'], CatalogFeeMeta>([
  ['BASE_FREIGHT', { order: 0, category: 'BASE', vat_applicable: true, label: 'Cước chính' }],
  ['SURCHARGE', { order: 1, category: 'SURCHARGE', vat_applicable: true, label: 'Phụ phí' }],
  [
    'REMOTE_AREA_SURCHARGE',
    { order: 2, category: 'SURCHARGE', vat_applicable: true, label: 'Phụ phí vùng xa' },
  ],
  ['COD_FEE', { order: 3, category: 'COD', vat_applicable: true, label: 'Phí thu hộ' }],
  [
    'INSURANCE_FEE',
    { order: 4, category: 'INSURANCE', vat_applicable: true, label: 'Phí bảo hiểm' },
  ],
  ['RETURN_FEE', { order: 5, category: 'RETURN', vat_applicable: true, label: 'Phí hoàn' }],
  ['OTHER_FEE', { order: 6, category: 'SURCHARGE', vat_applicable: true, label: 'Phí khác' }],
  ['VAT', { order: 7, category: 'VAT', vat_applicable: false, label: 'Thuế GTGT' }],
]);

export const FEE_COMPONENT_LABELS: Record<NormalizedQuoteFeeComponent['code'], string> = {
  BASE_FREIGHT: 'Cước chính',
  SURCHARGE: 'Phụ phí',
  REMOTE_AREA_SURCHARGE: 'Phụ phí vùng xa',
  COD_FEE: 'Phí thu hộ',
  INSURANCE_FEE: 'Phí bảo hiểm',
  RETURN_FEE: 'Phí hoàn',
  OTHER_FEE: 'Phí khác',
  VAT: 'Thuế GTGT',
};

export const VAT_STATE_META: Record<
  NormalizedQuoteVat['state'],
  { label: string; badgeClass: string; explanation: string }
> = {
  SEPARATE: {
    label: 'VAT tách dòng',
    badgeClass: 'badge-info',
    explanation: 'Thuế GTGT được hãng tách thành một dòng riêng trong bảng phí.',
  },
  INCLUDED: {
    label: 'Đã gồm VAT',
    badgeClass: 'badge-ok',
    explanation: 'Hãng báo tổng cước đã bao gồm thuế GTGT; hệ thống không tự tính ngược tiền thuế.',
  },
  EXCLUDED: {
    label: 'Chưa gồm VAT',
    badgeClass: 'badge-warn',
    explanation: 'Tổng cước chưa gồm thuế GTGT; hãng không tách số tiền VAT cụ thể.',
  },
  UNKNOWN: {
    label: 'Chưa nêu VAT',
    badgeClass: 'badge-warn',
    explanation:
      'Hãng không nêu tình trạng thuế GTGT; hệ thống không tự giả định đã gồm hay chưa gồm VAT.',
  },
};

export const EXPIRY_SOURCE_LABEL: Record<NormalizedQuoteOption['expiry_source'], string> = {
  PROVIDER: 'Theo hãng vận chuyển',
  PLATFORM_POLICY: 'Theo chính sách nền tảng',
};

const NORMALIZED_KEYS = [
  'service_code',
  'fee_catalog_revision',
  'components',
  'subtotal_excl_vat_vnd',
  'vat',
  'total_payable_vnd',
  'sla',
  'pickup_window',
  'received_at',
  'expires_at',
  'expiry_source',
  'state',
] as const;

const COMPONENT_KEYS = ['code', 'category', 'amount_vnd', 'vat_applicable'] as const;
const VAT_KEYS = ['state', 'amount_vnd'] as const;
const SLA_KEYS = ['estimated_delivery_at', 'min_days', 'max_days'] as const;
const PICKUP_WINDOW_KEYS = ['start_at', 'end_at'] as const;

const VAT_STATES = new Set<string>(['SEPARATE', 'INCLUDED', 'EXCLUDED', 'UNKNOWN']);
const EXPIRY_SOURCES = new Set<string>(['PROVIDER', 'PLATFORM_POLICY']);
const QUOTE_STATES = new Set<string>(['AVAILABLE', 'EXPIRED']);

function isPlainClosedRecord(
  raw: unknown,
  keys: readonly string[]
): raw is Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) return false;
  if (Object.getOwnPropertySymbols(raw).length > 0) return false;
  const ownKeys = Object.keys(raw);
  if (ownKeys.length !== keys.length) return false;
  return keys.every((key) => {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    return desc !== undefined && 'value' in desc;
  });
}

function isSafeQuoteVnd(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_QUOTE_FEE_VND
  );
}

function isSlaDay(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SLA_DAYS
  );
}

/**
 * Strict RFC 3339 date-time parser matching A1 `quote-wire.ts` D6: real calendar day,
 * hour 0..23, minute 0..59, second 0..59, offset within +-23:59. Returns epoch ms or null.
 */
export function parseStrictDateTimeMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = STRICT_DATE_TIME_RE.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const oh = Number(m[8] ?? 0);
  const om = Number(m[9] ?? 0);
  if (h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59) return null;
  const check = new Date(0);
  check.setUTCFullYear(y, mo - 1, d);
  check.setUTCHours(h, mi, s, 0);
  const real =
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === mo - 1 &&
    check.getUTCDate() === d &&
    check.getUTCHours() === h &&
    check.getUTCMinutes() === mi &&
    check.getUTCSeconds() === s;
  if (!real) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export interface ParentLiveQuoteOption {
  service_code: string;
  total_fee_vnd: number;
  expires_at: string | null;
  sla_days: { min_days: number; max_days: number } | null;
}

/**
 * Strictly decodes `LiveQuoteOption.normalized` (FEAT-QTE-02) and cross-checks every invariant
 * against the parent `LiveQuoteOption` wire fields. Any malformed, contradictory, or extra/raw
 * provider attribute returns `null` (fail closed).
 */
export function decodeNormalizedQuoteOption(
  raw: unknown,
  parent: ParentLiveQuoteOption
): NormalizedQuoteOption | null {
  if (!isPlainClosedRecord(raw, NORMALIZED_KEYS)) return null;

  if (
    typeof raw.service_code !== 'string' ||
    !SERVICE_CODE_RE.test(raw.service_code) ||
    raw.service_code !== parent.service_code
  ) {
    return null;
  }

  if (
    typeof raw.fee_catalog_revision !== 'string' ||
    !raw.fee_catalog_revision.trim() ||
    raw.fee_catalog_revision.length > 64
  ) {
    return null;
  }

  if (!isSafeQuoteVnd(raw.total_payable_vnd) || raw.total_payable_vnd !== parent.total_fee_vnd) {
    return null;
  }

  // Components: dense array, 1..16 items, catalog order, no duplicates, BASE_FREIGHT required, exact sum
  if (
    !Array.isArray(raw.components) ||
    Object.getPrototypeOf(raw.components) !== Array.prototype ||
    raw.components.length < 1 ||
    raw.components.length > MAX_FEE_LINES
  ) {
    return null;
  }

  const components: NormalizedQuoteFeeComponent[] = [];
  let lastOrder = -1;
  let hasBaseFreight = false;
  let vatLineAmount: number | null = null;
  let componentSum = 0;

  for (let i = 0; i < raw.components.length; i += 1) {
    if (!Object.hasOwn(raw.components, i)) return null;
    const item: unknown = raw.components[i];
    if (!isPlainClosedRecord(item, COMPONENT_KEYS)) return null;
    if (typeof item.code !== 'string') return null;
    const catalogMeta = FEE_CATALOG.get(item.code as NormalizedQuoteFeeComponent['code']);
    if (!catalogMeta) return null;
    if (catalogMeta.order <= lastOrder) return null;
    lastOrder = catalogMeta.order;
    if (item.category !== catalogMeta.category) return null;
    if (item.vat_applicable !== catalogMeta.vat_applicable) return null;
    if (!isSafeQuoteVnd(item.amount_vnd)) return null;

    componentSum += item.amount_vnd;
    if (!Number.isSafeInteger(componentSum) || componentSum > MAX_QUOTE_FEE_VND) return null;

    const code = item.code as NormalizedQuoteFeeComponent['code'];
    if (code === 'BASE_FREIGHT') hasBaseFreight = true;
    if (code === 'VAT') vatLineAmount = item.amount_vnd;

    components.push({
      code,
      category: catalogMeta.category,
      amount_vnd: item.amount_vnd,
      vat_applicable: catalogMeta.vat_applicable,
    });
  }

  if (!hasBaseFreight || componentSum !== raw.total_payable_vnd) return null;

  // VAT and subtotal_excl_vat_vnd consistency (D5: never guessed, never contradictory)
  if (!isPlainClosedRecord(raw.vat, VAT_KEYS)) return null;
  if (typeof raw.vat.state !== 'string' || !VAT_STATES.has(raw.vat.state)) return null;
  const vatState = raw.vat.state as NormalizedQuoteVat['state'];
  const rawVatAmount = raw.vat.amount_vnd;
  const rawSubtotal = raw.subtotal_excl_vat_vnd;

  let vatAmount: number | null = null;
  let subtotalExclVat: number | null = null;

  if (vatState === 'SEPARATE') {
    if (
      vatLineAmount === null ||
      !isSafeQuoteVnd(rawVatAmount) ||
      rawVatAmount !== vatLineAmount ||
      !isSafeQuoteVnd(rawSubtotal) ||
      rawSubtotal !== raw.total_payable_vnd - vatLineAmount
    ) {
      return null;
    }
    vatAmount = rawVatAmount;
    subtotalExclVat = rawSubtotal;
  } else if (vatState === 'EXCLUDED') {
    if (
      vatLineAmount !== null ||
      rawVatAmount !== null ||
      !isSafeQuoteVnd(rawSubtotal) ||
      rawSubtotal !== raw.total_payable_vnd
    ) {
      return null;
    }
    vatAmount = null;
    subtotalExclVat = rawSubtotal;
  } else {
    // INCLUDED or UNKNOWN: no VAT line, null vat amount, null subtotal_excl_vat_vnd
    if (vatLineAmount !== null || rawVatAmount !== null || rawSubtotal !== null) {
      return null;
    }
    vatAmount = null;
    subtotalExclVat = null;
  }

  // SLA consistency with parent sla_days
  if (!isPlainClosedRecord(raw.sla, SLA_KEYS)) return null;
  const edd = raw.sla.estimated_delivery_at;
  if (edd !== null && parseStrictDateTimeMs(edd) === null) return null;
  const minDays = raw.sla.min_days;
  const maxDays = raw.sla.max_days;
  let sla: NormalizedQuoteSla;
  if (minDays === null && maxDays === null) {
    if (parent.sla_days !== null) return null;
    sla = { estimated_delivery_at: edd as string | null, min_days: null, max_days: null };
  } else if (isSlaDay(minDays) && isSlaDay(maxDays) && minDays <= maxDays) {
    if (
      parent.sla_days === null ||
      parent.sla_days.min_days !== minDays ||
      parent.sla_days.max_days !== maxDays
    ) {
      return null;
    }
    sla = { estimated_delivery_at: edd as string | null, min_days: minDays, max_days: maxDays };
  } else {
    return null;
  }

  // Pickup window: null or strict start_at < end_at
  let pickupWindow: NormalizedQuotePickupWindow | null = null;
  if (raw.pickup_window !== null) {
    if (!isPlainClosedRecord(raw.pickup_window, PICKUP_WINDOW_KEYS)) return null;
    const startMs = parseStrictDateTimeMs(raw.pickup_window.start_at);
    const endMs = parseStrictDateTimeMs(raw.pickup_window.end_at);
    if (startMs === null || endMs === null || startMs >= endMs) return null;
    pickupWindow = {
      start_at: raw.pickup_window.start_at as string,
      end_at: raw.pickup_window.end_at as string,
    };
  }

  // Receipt time, expiry, expiry source, and receipt-time quoteState (D7 & D10)
  const receivedMs = parseStrictDateTimeMs(raw.received_at);
  const expiresMs = parseStrictDateTimeMs(raw.expires_at);
  if (receivedMs === null || expiresMs === null) return null;
  if (raw.expires_at !== parent.expires_at) return null;

  if (typeof raw.expiry_source !== 'string' || !EXPIRY_SOURCES.has(raw.expiry_source)) return null;
  const expirySource = raw.expiry_source as NormalizedQuoteOption['expiry_source'];
  if (typeof raw.state !== 'string' || !QUOTE_STATES.has(raw.state)) return null;
  const state = raw.state as NormalizedQuoteOption['state'];

  if (expiresMs > receivedMs + MAX_QUOTE_TTL_MS) return null;
  if (expirySource === 'PLATFORM_POLICY') {
    const ttlMs = expiresMs - receivedMs;
    if (ttlMs !== PLATFORM_QUOTE_TTL_MS && ttlMs !== MAX_QUOTE_TTL_MS) return null;
  }
  const expectedState: NormalizedQuoteOption['state'] =
    receivedMs < expiresMs ? 'AVAILABLE' : 'EXPIRED';
  if (state !== expectedState) return null;

  return {
    service_code: raw.service_code,
    fee_catalog_revision: raw.fee_catalog_revision,
    components,
    subtotal_excl_vat_vnd: subtotalExclVat,
    vat: { state: vatState, amount_vnd: vatAmount },
    total_payable_vnd: raw.total_payable_vnd,
    sla,
    pickup_window: pickupWindow,
    received_at: raw.received_at as string,
    expires_at: raw.expires_at as string,
    expiry_source: expirySource,
    state,
  };
}

/**
 * Live quote validity state at `nowMs` (BR-QTE-03). If the server already marked the quote
 * `EXPIRED` at receipt, it stays `EXPIRED` regardless of client clock skew.
 */
export function effectiveQuoteState(
  normalized: Pick<NormalizedQuoteOption, 'state' | 'expires_at'>,
  nowMs: number
): 'AVAILABLE' | 'EXPIRED' {
  if (normalized.state === 'EXPIRED') return 'EXPIRED';
  if (!Number.isFinite(nowMs)) return 'EXPIRED';
  const expiresMs = Date.parse(normalized.expires_at);
  if (!Number.isFinite(expiresMs)) return 'EXPIRED';
  return nowMs < expiresMs ? 'AVAILABLE' : 'EXPIRED';
}

/** Human-readable remaining validity in Vietnamese using integer time units. */
export function formatRemainingExpiry(expiresAt: string, nowMs: number): string {
  if (!Number.isFinite(nowMs)) return 'Đã hết hạn';
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) return 'Đã hết hạn';
  const diffSec = Math.floor((expiresMs - nowMs) / 1000);
  if (diffSec < 60) return `Còn ${Math.max(1, diffSec)} giây`;
  const totalMin = Math.floor(diffSec / 60);
  if (totalMin < 60) return `Còn ${totalMin} phút`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins === 0 ? `Còn ${hours} giờ` : `Còn ${hours} giờ ${mins} phút`;
}

export function formatSlaDays(minDays: number | null, maxDays: number | null): string {
  if (minDays === null || maxDays === null) return 'Hãng không cam kết';
  if (minDays === maxDays) return `${minDays} ngày`;
  return `${minDays}–${maxDays} ngày`;
}

const VN_DATE_KEY = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

const VN_TIME_ONLY = new Intl.DateTimeFormat('vi-VN', {
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

export function formatPickupWindow(window: NormalizedQuotePickupWindow | null): string {
  if (window === null) return 'Hãng không nêu khung lấy hàng';
  const start = new Date(window.start_at);
  const end = new Date(window.end_at);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${window.start_at} – ${window.end_at}`;
  }
  const startDay = VN_DATE_KEY.format(start);
  const endDay = VN_DATE_KEY.format(end);
  if (startDay === endDay) {
    return `${startDay}, ${VN_TIME_ONLY.format(start)} – ${VN_TIME_ONLY.format(end)}`;
  }
  return `${formatTimestamp(window.start_at)} – ${formatTimestamp(window.end_at)}`;
}

export function availabilityGuidance(
  availability: 'AVAILABLE' | 'UNSUPPORTED' | 'UNKNOWN_ERROR' | 'ACCOUNT_ACTION_REQUIRED',
  reasonCode: string | null
): string | null {
  if (availability === 'AVAILABLE') return null;
  if (availability === 'UNSUPPORTED') {
    if (reasonCode === 'NO_MATCHING_SERVICE') {
      return 'Không có dịch vụ nào của hãng khớp bộ lọc mã dịch vụ đã nhập. Hãy xóa hoặc đổi bộ lọc để kiểm tra lại.';
    }
    if (reasonCode?.includes('NOT_MAPPED')) {
      return 'Địa chỉ gửi hoặc nhận chưa có mã tương ứng trên danh mục hãng vận chuyển này. Hãy kiểm tra lại địa chỉ hoặc chọn hãng khác.';
    }
    const label = reasonCode && reasonCode !== 'ROUTE_NOT_SERVED' ? 'Lý do khác. ' : '';
    return `${label}Hãng không phục vụ tuyến hoặc cấu hình kiện hàng này. Bạn có thể chỉnh thông số kiện hàng hoặc chọn phương án từ hãng khác.`;
  }
  if (availability === 'ACCOUNT_ACTION_REQUIRED') {
    const label = reasonCode && reasonCode !== 'TOKEN_EXPIRED' ? 'Lý do khác. ' : '';
    return `${label}Tài khoản hãng đang cần xác thực lại thông tin kết nối hoặc quyền sử dụng trước khi lấy báo giá.`;
  }
  switch (reasonCode) {
    case 'ADAPTER_UNAVAILABLE':
      return 'Kết nối báo giá trực tiếp của hãng này chưa sẵn sàng — đây không phải từ chối tuyến. Bạn có thể chọn hãng khác hoặc thử lại sau.';
    case 'INVALID_RESPONSE':
      return 'Phản hồi báo giá từ hãng không đúng chuẩn hoặc sai tổng thành phần phí nên đã bị chặn an toàn — không phải từ chối tuyến. Bạn có thể thử hỏi lại tài khoản này.';
    case 'ADDRESS_MAPPING_UNAVAILABLE':
      return 'Chưa có bảng ánh xạ địa chỉ đang hiệu lực cho hãng này — không phải từ chối tuyến. Vui lòng kiểm tra cấu hình ánh xạ địa chỉ hoặc thử lại sau.';
    case 'TIMEOUT':
      return 'Hãng quá thời gian phản hồi trong ngân sách chờ — trạng thái này không có nghĩa là tuyến bị từ chối. Bạn có thể thử hỏi lại riêng tài khoản này hoặc chọn hãng khác đang sẵn sàng.';
    default: {
      const label = reasonCode && reasonCode !== 'PROVIDER_ERROR' ? 'Lý do khác. ' : '';
      return `${label}Hãng chưa kịp phản hồi hoặc gặp sự cố tạm thời — trạng thái này không có nghĩa là tuyến bị từ chối. Bạn có thể thử hỏi lại riêng tài khoản này hoặc chọn phương án từ hãng khác đang sẵn sàng.`;
    }
  }
}
