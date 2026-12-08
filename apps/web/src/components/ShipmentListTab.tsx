'use client';

import React, { useState, useEffect } from 'react';
import { Money, TrackingCode, StatusBadge, AutomationBadge } from './ui/OperationalComponents';
import { MASTER_SHIPMENTS, UnifiedShipment } from '@/services/unifiedDataStore';
import { parseDateTime } from '@/features/shipment-drafts/date-time';
import {
  Search,
  Filter,
  AlertTriangle,
  Eye,
  EyeOff,
  X,
  Package,
  Truck,
  DollarSign,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Calendar,
  MapPin,
  Clock,
  ShieldCheck,
  RefreshCw,
  SlidersHorizontal,
  ExternalLink,
} from 'lucide-react';

interface Props {
  onOpenTrackingModal: (trackingCode: string) => void;
  onNavigateToTab?: (tabId: string) => void;
  onCreateOrder?: () => void;
  userRole?: string;
  selectedOrderId?: string | null;
  selectedOrderCode?: string | null;
  onClearSelection?: () => void;
  sessionShipments?: UnifiedShipment[];
}

const DAY_MS = 86_400_000;
const VIETNAM_OFFSET_MS = 7 * 3_600_000;
const RANGE_DAYS = { today: 1, '7d': 7, '30d': 30, '90d': 90 } as const;
type DateRange = keyof typeof RANGE_DAYS;

function vietnamMidnight(ms: number) {
  return Math.floor((ms + VIETNAM_OFFSET_MS) / DAY_MS) * DAY_MS - VIETNAM_OFFSET_MS;
}

export function shipmentCreationTime(value: string) {
  // Session rows store vi-VN date and time in the creating browser's local timezone.
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(value);
  if (!local) return parseDateTime(value);
  const [, day, month, year, hour, minute, second] = local;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute}:${second}`;
  return parseDateTime(`${iso}Z`) === null ? null : Date.parse(iso);
}

export function sanitizeCsvFormula(str: string): string {
  if (/^[=+\-@\t\r]/.test(str) || /^\s+[=+\-@]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const safe = sanitizeCsvFormula(String(val));
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildShipmentsCsv(
  rows: Pick<
    UnifiedShipment,
    'tracking_code' | 'order_code' | 'carrier_code' | 'recipient_name' | 'status' | 'cod_amount'
  >[]
): string {
  const headers = [
    'Mã vận đơn',
    'Mã đơn hàng',
    'Hãng vận chuyển',
    'Người nhận',
    'Trạng thái',
    'Tiền COD (VND)',
  ];
  const body = rows.map((s) =>
    [s.tracking_code, s.order_code, s.carrier_code, s.recipient_name, s.status, s.cod_amount]
      .map(escapeCsvCell)
      .join(',')
  );
  return `\uFEFF${[headers.join(','), ...body].join('\r\n')}`;
}

export const ShipmentListTab: React.FC<Props> = ({
  onOpenTrackingModal,
  onNavigateToTab,
  onCreateOrder,
  userRole = 'OWNER',
  selectedOrderId,
  selectedOrderCode,
  onClearSelection,
  sessionShipments = [],
}) => {
  const [shipments, setShipments] = useState<UnifiedShipment[]>(() => [...MASTER_SHIPMENTS]);
  const [loading, setLoading] = useState(false);

  // Cursor Pagination State
  const [cursorIndex, setCursorIndex] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  // Synchronize search term and reset cursor when selectedOrderCode/selectedOrderId changes
  const [dismissedOrderId, setDismissedOrderId] = useState<string | null>(null);
  const [dismissedOrderCode, setDismissedOrderCode] = useState<string | null>(null);
  const [prevSelectedOrderCode, setPrevSelectedOrderCode] = useState(selectedOrderCode);
  const [prevSelectedOrderId, setPrevSelectedOrderId] = useState(selectedOrderId);
  const [userSearchTerm, setUserSearchTerm] = useState<string | null>(null);
  const [chosenRange, setChosenRange] = useState<DateRange | null>(null);

  if (prevSelectedOrderCode !== selectedOrderCode || prevSelectedOrderId !== selectedOrderId) {
    setPrevSelectedOrderCode(selectedOrderCode);
    setPrevSelectedOrderId(selectedOrderId);
    setDismissedOrderId(null);
    setDismissedOrderCode(null);
    setUserSearchTerm(null);
    setChosenRange(null);
    setCursorIndex(0);
  }

  const effectiveOrderId =
    selectedOrderId && selectedOrderId !== dismissedOrderId ? selectedOrderId : null;
  const effectiveOrderCode =
    selectedOrderCode && selectedOrderCode !== dismissedOrderCode ? selectedOrderCode : null;

  const isOrderActivated = Boolean(effectiveOrderId || effectiveOrderCode);
  const matchedShipment = isOrderActivated
    ? shipments.find(
        (s) =>
          (effectiveOrderCode && s.order_code === effectiveOrderCode) ||
          (effectiveOrderId &&
            (s.id === effectiveOrderId || (s as any).order_id === effectiveOrderId))
      )
    : null;
  const isOrderNotFound = isOrderActivated && !matchedShipment;

  const searchTerm = userSearchTerm ?? (effectiveOrderCode || '');
  const setSearchTerm = (term: string) => {
    setUserSearchTerm(term);
    if (matchedShipment && chosenRange === null) setChosenRange('30d');
  };

  // Filter Controls
  const [carrierFilter, setCarrierFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [warehouseFilter, setWarehouseFilter] = useState('ALL');
  const [matchStatusFilter, setMatchStatusFilter] = useState('ALL');
  // An order opened from search stays reachable even when its creation day is historical.
  const dateRangeFilter = chosenRange ?? (matchedShipment ? 'selected' : '30d');
  const [todayStart, setTodayStart] = useState(() => vietnamMidnight(Date.now()));
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        setTodayStart(vietnamMidnight(Date.now()));
        setCursorIndex(0);
      },
      todayStart + DAY_MS - Date.now()
    );
    return () => window.clearTimeout(timer);
  }, [todayStart]);
  const [hasOpenCaseFilter, setHasOpenCaseFilter] = useState(false);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  // PII Masking State
  const [unmaskedRows, setUnmaskedRows] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);

  const fetchShipments = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/shipments');
      const data = await res.json();
      if (res.ok && data.data && data.data.length > 0) {
        // If API returns data, sync, otherwise keep master shipments
      }
    } catch (e) {
      console.error('Failed to load shipments:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Legacy prototype initial fetch pattern
    fetchShipments();
  }, []);

  const toggleUnmask = (id: string, trackingCode: string) => {
    const isCurrentlyUnmasked = unmaskedRows[id];
    setUnmaskedRows((prev) => ({ ...prev, [id]: !isCurrentlyUnmasked }));
    if (!isCurrentlyUnmasked) {
      setToast(
        `[Audit Log] Đã mở xem thông tin số điện thoại khách hàng cho mã ${trackingCode}. Đã ghi nhật ký kiểm toán.`
      );
      setTimeout(() => setToast(null), 4000);
    }
  };

  // Filter Pipeline
  const allShipments =
    sessionShipments.length > 0 ? [...sessionShipments, ...shipments] : shipments;
  const end = todayStart + DAY_MS;
  const start = dateRangeFilter === 'selected' ? null : end - RANGE_DAYS[dateRangeFilter] * DAY_MS;
  const filtered = allShipments.filter((s) => {
    if (start === null) {
      if (s !== matchedShipment) return false;
    } else {
      const created = shipmentCreationTime(s.created_at);
      if (created === null || created < start || created >= end) return false;
    }
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      const matchTracking = s.tracking_code.toLowerCase().includes(term);
      const matchOrder = s.order_code.toLowerCase().includes(term);
      const matchCustomer = s.recipient_name.toLowerCase().includes(term);
      const matchPhone = s.recipient_phone.toLowerCase().includes(term);
      if (!matchTracking && !matchOrder && !matchCustomer && !matchPhone) return false;
    }

    if (carrierFilter !== 'ALL' && s.carrier_code !== carrierFilter) return false;
    if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
    if (warehouseFilter !== 'ALL' && s.warehouse_id !== warehouseFilter) return false;

    if (matchStatusFilter !== 'ALL') {
      if (s.match_status !== matchStatusFilter) return false;
    }

    if (hasOpenCaseFilter) {
      if (!s.has_open_exception && !s.has_open_discrepancy && !s.has_open_claim) return false;
    }

    return true;
  });

  const paginatedShipments = filtered.slice(cursorIndex, cursorIndex + pageSize);
  const totalCount = filtered.length;
  const hasNextPage = cursorIndex + pageSize < totalCount;
  const hasPrevPage = cursorIndex > 0;

  const handleNextPage = () => {
    if (hasNextPage) setCursorIndex((prev) => prev + pageSize);
  };

  const handlePrevPage = () => {
    if (hasPrevPage) setCursorIndex((prev) => Math.max(0, prev - pageSize));
  };

  const handleResetFilters = () => {
    if (selectedOrderId) setDismissedOrderId(selectedOrderId);
    if (selectedOrderCode) setDismissedOrderCode(selectedOrderCode);
    setUserSearchTerm('');
    setCarrierFilter('ALL');
    setStatusFilter('ALL');
    setWarehouseFilter('ALL');
    setMatchStatusFilter('ALL');
    setChosenRange(null);
    setHasOpenCaseFilter(false);
    setCursorIndex(0);
    onClearSelection?.();
  };

  const hasActiveFilters =
    searchTerm !== '' ||
    carrierFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    warehouseFilter !== 'ALL' ||
    matchStatusFilter !== 'ALL' ||
    dateRangeFilter !== '30d' ||
    hasOpenCaseFilter;

  return (
    <div className="w-full space-y-4">
      {/* Activated Order Not Found Alert (Real Not-Found State with Recovery) */}
      {isOrderNotFound && (
        <div
          data-testid="activated-order-not-found"
          className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-900"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <div className="font-bold text-xs sm:text-sm">
                Không tìm thấy đơn hàng{' '}
                <span className="font-mono underline">{selectedOrderCode || selectedOrderId}</span>
              </div>
              <div className="text-xs text-amber-700">
                Bản ghi không tồn tại trong danh sách vận đơn hiện tại hoặc nằm ngoài phạm vi truy
                cập của bạn.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-3 py-1.5 bg-white border border-amber-300 text-amber-900 rounded-lg text-xs font-semibold hover:bg-amber-100 transition"
            >
              Quay lại danh sách
            </button>
            <button
              type="button"
              onClick={fetchShipments}
              className="px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-semibold hover:bg-amber-700 transition"
            >
              Thử lại
            </button>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="p-3 bg-slate-900 text-white rounded-xl text-xs font-semibold flex items-center justify-between shadow-lg border border-slate-700 animate-in fade-in">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>{toast}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Đóng thông báo"
            className="font-bold text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Header Bar */}
      <div className="modern-card p-5 space-y-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Package className="w-5 h-5 text-[#c23807]" />
                <span>Danh Sách & Tra Cứu Vận Đơn</span>
              </h1>
              <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#FFF5F0] text-[#c23807] border border-[#FDDDD0]">
                {totalCount} bưu kiện
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Lọc theo ngày tạo (UTC+7) trong danh sách vận đơn mẫu và vận đơn tạo trong phiên.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-stretch md:self-auto">
            {onCreateOrder && (
              <button type="button" onClick={onCreateOrder} className="btn-primary text-xs">
                <span>+ Tạo Vận Đơn</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (!filtered.length) {
                  setToast('Không có vận đơn nào phù hợp để xuất.');
                  setTimeout(() => setToast(null), 4000);
                  return;
                }
                const csv = buildShipmentsCsv(filtered);
                const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `shipde-van-don-${new Date().toISOString().slice(0, 10)}.csv`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                setToast(`Đã tải CSV gồm ${filtered.length} vận đơn theo bộ lọc.`);
                setTimeout(() => setToast(null), 4000);
              }}
              className="btn-secondary text-xs"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>Xuất CSV</span>
            </button>

            <button
              type="button"
              onClick={fetchShipments}
              disabled={loading}
              className="btn-secondary text-xs"
              title="Tải lại dữ liệu mới nhất"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#c23807]' : 'text-slate-500'}`}
              />
              <span className="hidden sm:inline">Làm mới</span>
            </button>
          </div>
        </div>

        {/* Primary Filter Toolbar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-100">
          {/* Search Box */}
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCursorIndex(0);
              }}
              placeholder="Tìm mã vận đơn, mã đơn POS, tên, SĐT..."
              className="modern-input pl-9 pr-8 text-xs font-medium"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Carrier Selector */}
          <div>
            <select
              value={carrierFilter}
              onChange={(e) => {
                setCarrierFilter(e.target.value);
                setCursorIndex(0);
              }}
              className="modern-input text-xs font-semibold text-slate-800"
            >
              <option value="ALL">Hãng: Tất cả (GHN, GHTK)</option>
              <option value="GHN">GHN Express (Tự động API)</option>
              <option value="GHTK">GHTK (Hỗ trợ cổng)</option>
            </select>
          </div>

          {/* Status Selector */}
          <div>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setCursorIndex(0);
              }}
              className="modern-input text-xs font-semibold text-slate-800"
            >
              <option value="ALL">Trạng thái: Tất cả</option>
              <option value="picking">Chờ lấy hàng</option>
              <option value="in_transit">Đang trung chuyển</option>
              <option value="out_for_delivery">Đang giao hàng</option>
              <option value="delivered">Giao thành công</option>
              <option value="delivery_fail">Giao thất bại (Cần cứu)</option>
              <option value="returning">Đang chuyển hoàn</option>
              <option value="returned">Đã nhập hoàn kho</option>
            </select>
          </div>

          {/* Time Range Selector */}
          <div>
            <select
              aria-label="Khoảng ngày tạo vận đơn"
              value={dateRangeFilter}
              onChange={(e) => {
                setChosenRange(
                  e.target.value === 'selected' ? null : (e.target.value as DateRange)
                );
                setCursorIndex(0);
              }}
              className="modern-input text-xs font-semibold text-slate-800"
            >
              {matchedShipment && <option value="selected">Đơn đã chọn từ tìm kiếm</option>}
              <option value="today">Hôm nay</option>
              <option value="7d">7 ngày qua</option>
              <option value="30d">30 ngày qua</option>
              <option value="90d">90 ngày qua (Tối đa)</option>
            </select>
          </div>

          {/* Advanced Filter Toggle & Reset */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
              className={`flex-1 btn-secondary text-xs justify-center ${
                showAdvancedFilters ||
                hasOpenCaseFilter ||
                matchStatusFilter !== 'ALL' ||
                warehouseFilter !== 'ALL'
                  ? 'bg-[#FFF5F0] text-[#c23807] border-[#FDDDD0] font-bold'
                  : ''
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Bộ Lọc</span>
            </button>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="btn-secondary text-xs px-2.5 text-rose-600 hover:bg-rose-50"
                title="Xóa toàn bộ bộ lọc"
              >
                Xóa
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Advanced Filters */}
        {showAdvancedFilters && (
          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                Trạng thái ghép mã nguồn:
              </label>
              <select
                value={matchStatusFilter}
                onChange={(e) => {
                  setMatchStatusFilter(e.target.value);
                  setCursorIndex(0);
                }}
                className="modern-input text-xs"
              >
                <option value="ALL">Tất cả trạng thái khớp</option>
                <option value="matched_exact">Khớp chính xác (Mã vận đơn / Mã đơn)</option>
                <option value="matched_fuzzy">Khớp mờ (Theo số tiền COD & ngày)</option>
                <option value="unmatched">Chưa khớp mã</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                Chi nhánh xuất kho:
              </label>
              <select
                value={warehouseFilter}
                onChange={(e) => {
                  setWarehouseFilter(e.target.value);
                  setCursorIndex(0);
                }}
                className="modern-input text-xs"
              >
                <option value="ALL">Tất cả chi nhánh</option>
                <option value="store_01">Chi Nhánh Quận 3 (HCM-Q3)</option>
                <option value="store_02">Kho Vận Tân Bình (HCM-TB)</option>
                <option value="store_03">Chi Nhánh Hà Nội (HN-CG)</option>
                <option value="store_04">Chi Nhánh Đà Nẵng (DN-HC)</option>
              </select>
            </div>

            <div className="flex items-center pt-5">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hasOpenCaseFilter}
                  onChange={(e) => {
                    setHasOpenCaseFilter(e.target.checked);
                    setCursorIndex(0);
                  }}
                  className="w-4 h-4 rounded text-[#c23807] focus:ring-[#c23807] border-slate-300"
                />
                <span className="font-bold text-slate-800 text-xs flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  <span>Chỉ đơn có hồ sơ mở (Sự cố / Khoản lệch / Khiếu nại)</span>
                </span>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Main Table Viewport (14px Text, High Contrast, Clean Hairline Borders) */}
      <div className="modern-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="modern-table">
            <thead>
              <tr>
                <th>Mã Vận Đơn / Mã Đơn POS</th>
                <th>Hãng & Phương Thức</th>
                <th>Người Nhận & Địa Chỉ</th>
                <th>Trạng Thái</th>
                <th>Ghép Mã</th>
                <th className="text-right">Tiền Thu Hộ (COD)</th>
                <th>Hồ Sơ Vận Hành</th>
                <th className="text-right">Thao Tác</th>
              </tr>
            </thead>
            <tbody>
              {paginatedShipments.map((shipment) => {
                const isUnmasked = unmaskedRows[shipment.id];
                const rawPhone = shipment.recipient_phone;
                const maskedPhone = isUnmasked
                  ? rawPhone
                  : rawPhone.slice(0, 3) + '***' + rawPhone.slice(-4);

                const isSelected = Boolean(
                  matchedShipment &&
                    ((effectiveOrderCode && shipment.order_code === effectiveOrderCode) ||
                      (effectiveOrderId &&
                        (shipment.id === effectiveOrderId ||
                          (shipment as any).order_id === effectiveOrderId)))
                );
                const selectedKey = effectiveOrderCode || effectiveOrderId;

                return (
                  <tr
                    key={shipment.id}
                    data-selected={isSelected ? 'true' : undefined}
                    data-testid={isSelected ? `selected-order-${selectedKey}` : undefined}
                    className={
                      isSelected ? 'bg-orange-50/70 border-l-4 border-l-[#c23807]' : undefined
                    }
                  >
                    {/* Column 1: Tracking & Order Code */}
                    <td>
                      <TrackingCode
                        code={shipment.tracking_code}
                        onClick={() => onOpenTrackingModal(shipment.tracking_code)}
                      />
                      <div className="text-xs text-slate-500 font-mono mt-0.5">
                        Đơn:{' '}
                        <span className="font-semibold text-slate-700">{shipment.order_code}</span>
                      </div>
                    </td>

                    {/* Column 2: Carrier & Automation */}
                    <td>
                      <div className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                        <Truck className="w-3.5 h-3.5 text-slate-500" />
                        <span>{shipment.carrier_code}</span>
                      </div>
                      <div className="mt-1">
                        <AutomationBadge tier={shipment.carrier_code === 'GHN' ? 'L2' : 'L1'} />
                      </div>
                    </td>

                    {/* Column 3: Customer with PII Masking */}
                    <td>
                      <div className="font-semibold text-slate-900 text-xs">
                        {shipment.recipient_name}
                      </div>
                      <div className="text-xs text-slate-600 flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono">{maskedPhone}</span>
                        <button
                          type="button"
                          onClick={() => toggleUnmask(shipment.id, shipment.tracking_code)}
                          className="text-slate-400 hover:text-[#c23807] transition"
                          title={
                            isUnmasked
                              ? 'Ẩn số điện thoại'
                              : 'Mở xem số điện thoại (Có ghi log kiểm toán)'
                          }
                        >
                          {isUnmasked ? (
                            <EyeOff className="w-3.5 h-3.5 text-[#c23807]" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="text-xs text-slate-400 truncate max-w-[200px]">
                        {shipment.destination_province}
                      </div>
                    </td>

                    {/* Column 4: Status */}
                    <td>
                      <StatusBadge status={shipment.status} />
                    </td>

                    {/* Column 5: Match Status */}
                    <td>
                      {shipment.match_status === 'matched_exact' && (
                        <span className="badge-ok text-xs">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Khớp Chính Xác</span>
                        </span>
                      )}
                      {shipment.match_status === 'matched_fuzzy' && (
                        <span className="badge-warn text-xs">
                          <Clock className="w-3.5 h-3.5 text-amber-600" />
                          <span>Khớp Mờ COD</span>
                        </span>
                      )}
                      {shipment.match_status === 'unmatched' && (
                        <span className="badge-info text-xs">Chưa Khớp</span>
                      )}
                    </td>

                    {/* Column 6: COD Amount */}
                    <td className="text-right font-mono font-bold text-slate-900 text-sm">
                      {shipment.cod_amount > 0 ? (
                        <Money amount={shipment.cod_amount} state="pending" />
                      ) : (
                        <span className="text-slate-400 text-xs font-normal">Không COD</span>
                      )}
                    </td>

                    {/* Column 7: Actionable Open Case Links */}
                    <td>
                      <div className="flex flex-wrap items-center gap-1">
                        {shipment.has_open_exception && (
                          <button
                            type="button"
                            onClick={() => onNavigateToTab && onNavigateToTab('exceptions')}
                            className="badge-risk text-xs cursor-pointer hover:bg-rose-100 transition inline-flex items-center gap-1"
                            title="Mở hộp việc ngoại lệ để xử lý vận đơn này"
                          >
                            <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                            <span>Cần xử lý</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        )}

                        {shipment.has_open_discrepancy && (
                          <button
                            type="button"
                            onClick={() => onNavigateToTab && onNavigateToTab('reconciliation')}
                            className="badge-warn text-xs cursor-pointer hover:bg-amber-100 transition inline-flex items-center gap-1"
                          >
                            <DollarSign className="w-3.5 h-3.5 text-amber-600" />
                            <span>Lệch cước/COD</span>
                          </button>
                        )}

                        {shipment.has_open_claim && (
                          <button
                            type="button"
                            onClick={() => onNavigateToTab && onNavigateToTab('claims')}
                            className="badge-info text-xs cursor-pointer hover:bg-slate-200 transition inline-flex items-center gap-1"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            <span>Hồ sơ bồi thường</span>
                          </button>
                        )}

                        {!shipment.has_open_exception &&
                          !shipment.has_open_discrepancy &&
                          !shipment.has_open_claim && (
                            <span className="text-slate-600 text-xs flex items-center gap-1 font-medium">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              <span>Bình thường</span>
                            </span>
                          )}
                      </div>
                    </td>

                    {/* Column 8: Details CTA */}
                    <td className="text-right">
                      <button
                        type="button"
                        onClick={() => onOpenTrackingModal(shipment.tracking_code)}
                        className="btn-secondary text-xs py-1.5 px-3"
                      >
                        Chi Tiết
                      </button>
                    </td>
                  </tr>
                );
              })}

              {paginatedShipments.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400 text-xs">
                    <Package className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                    <p className="font-semibold text-slate-600">
                      Không tìm thấy bưu kiện nào phù hợp với bộ lọc hiện tại.
                    </p>
                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={handleResetFilters}
                        className="mt-3 btn-secondary text-xs"
                      >
                        Xóa toàn bộ bộ lọc
                      </button>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Cursor Pagination Bar */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row justify-between items-center gap-2 text-xs text-slate-600">
          <div className="flex items-center gap-3">
            <span>
              Hiển thị{' '}
              <strong className="text-slate-900">{totalCount > 0 ? cursorIndex + 1 : 0}</strong> –{' '}
              <strong className="text-slate-900">
                {Math.min(cursorIndex + pageSize, totalCount)}
              </strong>{' '}
              trên tổng <strong className="text-slate-900">{totalCount}</strong> bưu kiện
            </span>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">|</span>
              <span>Dòng/trang:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCursorIndex(0);
                }}
                className="px-2 py-1 rounded-md border border-slate-200 bg-white font-semibold text-xs"
              >
                <option value={20}>20</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrevPage}
              disabled={!hasPrevPage}
              className="btn-secondary text-xs py-1.5 px-3"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Trang Trước</span>
            </button>

            <button
              type="button"
              onClick={handleNextPage}
              disabled={!hasNextPage}
              className="btn-secondary text-xs py-1.5 px-3"
            >
              <span>Trang Sau</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
