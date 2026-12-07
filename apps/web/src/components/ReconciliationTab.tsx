'use client';

import React, { useState } from 'react';
import { UIDiscrepancyItem, UIStatementBatch } from './types';
import { MASTER_DISCREPANCIES, MASTER_STATEMENTS } from '@/services/unifiedDataStore';
import {
  TrackingCode,
  Money,
  StatusBadge,
  AutomationBadge,
  ConfirmDialog,
} from './ui/OperationalComponents';
import { DiscrepancyType, DiscrepancyResolution } from '@/types/domain';
import {
  DollarSign,
  Upload,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  Lock,
  ChevronDown,
  ChevronUp,
  ShieldAlert,
  ArrowRight,
  Filter,
  Check,
  X,
} from 'lucide-react';

interface Props {
  discrepancies?: UIDiscrepancyItem[];
  onUpdateDiscrepancy?: (updated: UIDiscrepancyItem) => void;
  role?: string;
  selectedBatchId?: string | null;
  selectedDiscrepancyId?: string | null;
  statements?: UIStatementBatch[];
  onClearBatchSelection?: () => void;
  onClearDiscrepancySelection?: () => void;
}

export const ReconciliationTab: React.FC<Props> = ({
  discrepancies = MASTER_DISCREPANCIES,
  onUpdateDiscrepancy,
  role = 'OWNER',
  selectedBatchId,
  selectedDiscrepancyId,
  statements,
  onClearBatchSelection,
  onClearDiscrepancySelection,
}) => {
  const [prevDiscrepancies, setPrevDiscrepancies] = useState(discrepancies);
  const [items, setItems] = useState<UIDiscrepancyItem[]>(discrepancies);

  if (prevDiscrepancies !== discrepancies) {
    setPrevDiscrepancies(discrepancies);
    setItems(discrepancies);
  }

  const [selectedDiscrepancyType, setSelectedDiscrepancyType] = useState<string>('ALL');
  const [manualResolvingItem, setManualResolvingItem] = useState<UIDiscrepancyItem | null>(null);
  const [dismissedDiscrepancyId, setDismissedDiscrepancyId] = useState<string | null>(null);
  const [prevSelectedDiscrepancyId, setPrevSelectedDiscrepancyId] = useState(selectedDiscrepancyId);

  if (prevSelectedDiscrepancyId !== selectedDiscrepancyId) {
    setPrevSelectedDiscrepancyId(selectedDiscrepancyId);
    setDismissedDiscrepancyId(null);
    setManualResolvingItem(null);
  }

  const [dismissedBatchId, setDismissedBatchId] = useState<string | null>(null);
  const [prevSelectedBatchId, setPrevSelectedBatchId] = useState(selectedBatchId);

  if (prevSelectedBatchId !== selectedBatchId) {
    setPrevSelectedBatchId(selectedBatchId);
    setDismissedBatchId(null);
  }

  const effectiveBatchId =
    selectedBatchId && selectedBatchId !== dismissedBatchId ? selectedBatchId : null;
  const effectiveDiscrepancyId =
    selectedDiscrepancyId && selectedDiscrepancyId !== dismissedDiscrepancyId
      ? selectedDiscrepancyId
      : null;

  const resolvingItem =
    manualResolvingItem ??
    (effectiveDiscrepancyId ? items.find((d) => d.id === effectiveDiscrepancyId) || null : null);

  const setResolvingItem = (item: UIDiscrepancyItem | null) => {
    setManualResolvingItem(item);
    if (!item && effectiveDiscrepancyId) {
      setDismissedDiscrepancyId(effectiveDiscrepancyId);
    }
  };

  const [resolvingAction, setResolvingAction] = useState<DiscrepancyResolution>(
    DiscrepancyResolution.DISPUTE
  );
  const [isPeriodClosed, setIsPeriodClosed] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const availableStatements = statements && statements.length > 0 ? statements : MASTER_STATEMENTS;

  const isBatchActivated = Boolean(effectiveBatchId);
  const matchedBatch = isBatchActivated
    ? availableStatements.find((s) => s.id === effectiveBatchId)
    : null;
  const isBatchNotFound = isBatchActivated && !matchedBatch;
  const activeStatement = matchedBatch || availableStatements[0];
  const statementSummary = activeStatement;

  const isDiscrepancyActivated = Boolean(effectiveDiscrepancyId);
  const matchedDiscrepancy = isDiscrepancyActivated
    ? items.find((d) => d.id === effectiveDiscrepancyId)
    : null;
  const isDiscrepancyNotFound = isDiscrepancyActivated && !matchedDiscrepancy;

  const handleRecoverBatch = () => {
    if (selectedBatchId) setDismissedBatchId(selectedBatchId);
    onClearBatchSelection?.();
  };

  const handleRecoverDiscrepancy = () => {
    if (selectedDiscrepancyId) setDismissedDiscrepancyId(selectedDiscrepancyId);
    setSelectedDiscrepancyType('ALL');
    onClearDiscrepancySelection?.();
  };

  const openDiscrepancies = items.filter((d) => String(d.status).toUpperCase() === 'OPEN');
  const openCount = openDiscrepancies.length;
  const totalOpenAmount = openDiscrepancies.reduce((sum, d) => sum + d.discrepancy_amount, 0);

  const filteredDiscrepancies = items.filter((d) => {
    if (selectedDiscrepancyType === 'ALL') return true;
    return String(d.type).startsWith(selectedDiscrepancyType);
  });

  const handleResolveAction = (item: UIDiscrepancyItem, action: DiscrepancyResolution) => {
    // Maker-Checker Check
    if (item.created_by_user === 'usr_02' && role === 'OPS_CSKH') {
      setToastMessage(
        '[Quy tắc Tách quyền tài chính]: Bạn là nhân viên CSKH đã tạo yêu cầu xử lý đơn này, nên không được quyền tự duyệt chênh lệch. Vui lòng chuyển cho Kế toán viên độc lập duyệt.'
      );
      return;
    }

    setResolvingItem(item);
    setResolvingAction(action);
  };

  const handleConfirmResolution = async (reason: string) => {
    if (!resolvingItem) return;

    const updated: UIDiscrepancyItem = {
      ...resolvingItem,
      status: resolvingAction === DiscrepancyResolution.CONFIRMED ? 'CONFIRMED' : 'RESOLVED',
      reason: reason,
      version: (resolvingItem.version || 1) + 1,
    };

    setItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    if (onUpdateDiscrepancy) onUpdateDiscrepancy(updated);

    setToastMessage(`Đã xử lý chênh lệch cho mã ${resolvingItem.tracking_code} thành công.`);
    setResolvingItem(null);
    setTimeout(() => setToastMessage(null), 4000);
  };

  return (
    <div className="w-full space-y-6">
      {toastMessage && (
        <div className="p-3.5 bg-slate-900 text-white rounded-xl text-xs font-semibold flex items-center justify-between shadow-lg border border-slate-700 animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>{toastMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            aria-label="Đóng thông báo"
            className="font-bold text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Activated Batch Not Found Alert */}
      {isBatchNotFound && (
        <div
          data-testid="activated-batch-not-found"
          className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-900"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <div className="font-bold text-xs sm:text-sm">
                Không tìm thấy bảng kê đối soát{' '}
                <span className="font-mono underline">{selectedBatchId}</span>
              </div>
              <div className="text-xs text-amber-700">
                Bảng kê không tồn tại trong danh sách kỳ đối soát hoặc đã bị xóa.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRecoverBatch}
              className="px-3 py-1.5 bg-white border border-amber-300 text-amber-900 rounded-lg text-xs font-semibold hover:bg-amber-100 transition"
            >
              Quay lại kỳ gần nhất
            </button>
          </div>
        </div>
      )}

      {/* Statement Summary Card */}
      {!isBatchNotFound && (
        <div
          data-selected-batch={effectiveBatchId && matchedBatch ? 'true' : undefined}
          data-testid={
            effectiveBatchId && matchedBatch
              ? `selected-batch-${effectiveBatchId}`
              : `batch-${statementSummary.id}`
          }
          className={`rounded-xl border shadow-sm p-6 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 text-white border-slate-800 ${
            effectiveBatchId && matchedBatch
              ? 'bg-slate-800 ring-2 ring-(--primary)'
              : 'bg-slate-900'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold text-white flex items-center gap-2">
                <DollarSign className="w-5 h-5 text-[#c23807]" />
                <span>Đối Soát COD, Cước Vận Chuyển & Phụ Phí</span>
              </h1>
              <span className="badge-ok text-xs">
                {statementSummary.status === 'OPEN' ? 'Kỳ Mở' : 'Kỳ Đã Khóa'}
              </span>
              {effectiveBatchId && matchedBatch && (
                <span className="text-xs bg-[#c23807] px-2 py-0.5 rounded font-mono font-bold">
                  {matchedBatch.id}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300">
              {statementSummary.period} · {statementSummary.carrier} · Tổng{' '}
              {statementSummary.total_rows} dòng sao kê
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-xs text-slate-400">Tổng COD Đối Soát</div>
              <div className="text-xl font-bold font-mono text-emerald-400">
                <Money
                  amount={statementSummary.total_cod}
                  state="confirmed"
                  className="text-emerald-400 text-xl"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                if (openCount > 0) {
                  setToastMessage(
                    `Không thể chốt kỳ khi còn ${openCount} khoản chênh lệch chưa xử lý. Vui lòng duyệt hoặc chuyển kỳ.`
                  );
                  return;
                }
                setIsPeriodClosed(true);
                setToastMessage(
                  'Đã chốt sổ kỳ đối soát thành công. Dữ liệu đã được khóa bất biến.'
                );
              }}
              disabled={isPeriodClosed}
              className={`btn-primary text-xs ${isPeriodClosed ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              <Lock className="w-4 h-4" />
              <span>{isPeriodClosed ? 'Kỳ Đã Khóa' : 'Chốt Kỳ Đối Soát'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Discrepancy Classification Filter Bar */}
      <div className="modern-card p-4 space-y-3">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
          <div>
            <span className="font-bold text-slate-900 text-sm">
              Danh Sách Khoản Lệch Cần Xử Lý ({openCount} khoản mở)
            </span>
            <span className="text-xs text-slate-500 ml-2">
              Tổng giá trị chênh lệch:{' '}
              <strong className="text-rose-700 font-mono">
                <Money amount={totalOpenAmount} state="confirmed" className="inline" />
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto custom-scrollbar">
            {[
              { id: 'ALL', label: 'Tất Cả' },
              { id: 'D1', label: 'Lệch Cân' },
              { id: 'D2', label: 'Lệch Cước' },
              { id: 'D4', label: 'Trừ Trùng' },
              { id: 'D5', label: 'Lệch COD' },
              { id: 'D6', label: 'COD Quá Hạn' },
              { id: 'D7', label: 'Thiếu Dòng' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSelectedDiscrepancyType(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  selectedDiscrepancyType === f.id
                    ? 'bg-[#FFF5F0] text-[#c23807] font-bold border border-[#FDDDD0]'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Activated Discrepancy Not Found Alert */}
      {isDiscrepancyNotFound && (
        <div
          data-testid="activated-discrepancy-not-found"
          className="p-4 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-amber-900"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <div className="font-bold text-xs sm:text-sm">
                Không tìm thấy khoản sai lệch{' '}
                <span className="font-mono underline">{selectedDiscrepancyId}</span>
              </div>
              <div className="text-xs text-amber-700">
                Khoản sai lệch không tồn tại trong danh sách đối soát hoặc đã được xử lý xong.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRecoverDiscrepancy}
              className="px-3 py-1.5 bg-white border border-amber-300 text-amber-900 rounded-lg text-xs font-semibold hover:bg-amber-100 transition"
            >
              Quay lại danh sách sai lệch
            </button>
          </div>
        </div>
      )}

      {/* Discrepancies Table */}
      <div className="modern-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="modern-table">
            <thead>
              <tr>
                <th>Mã Vận Đơn / Mã Đơn</th>
                <th>Hãng</th>
                <th>Phân Loại Sai Lệch</th>
                <th>Số Liệu Khai Báo vs Sao Kê</th>
                <th className="text-right">Số Tiền Lệch</th>
                <th>Lý Do Chi Tiết</th>
                <th className="text-right">Thao Tác Duyệt</th>
              </tr>
            </thead>
            <tbody>
              {filteredDiscrepancies.map((disc) => {
                const isResolved = disc.status !== 'OPEN';
                const isSelected = Boolean(
                  matchedDiscrepancy && disc.id === effectiveDiscrepancyId
                );

                return (
                  <tr
                    key={disc.id}
                    data-selected={isSelected ? 'true' : undefined}
                    data-testid={
                      isSelected ? `selected-discrepancy-${effectiveDiscrepancyId}` : undefined
                    }
                    className={
                      isSelected ? 'bg-orange-50/70 border-l-4 border-l-[#c23807]' : undefined
                    }
                  >
                    <td>
                      <TrackingCode code={disc.tracking_code} />
                      <div className="text-xs text-slate-500 font-mono mt-0.5">
                        {disc.order_code}
                      </div>
                    </td>

                    <td className="font-bold text-xs text-slate-800">{disc.carrier_code}</td>

                    <td>
                      <StatusBadge status={disc.type} />
                    </td>

                    <td className="text-xs space-y-0.5">
                      <div className="text-slate-500">{disc.declared_value}</div>
                      <div className="font-semibold text-slate-900">{disc.charged_value}</div>
                    </td>

                    <td className="text-right font-mono font-bold text-rose-700 text-sm">
                      <Money amount={disc.discrepancy_amount} state="confirmed" />
                    </td>

                    <td className="text-xs text-slate-600 max-w-xs">{disc.reason}</td>

                    <td className="text-right space-x-1.5">
                      {isResolved ? (
                        <span className="badge-ok text-xs">Đã Xử Lý</span>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              handleResolveAction(disc, DiscrepancyResolution.CONFIRMED)
                            }
                            className="btn-secondary text-xs py-1 px-2.5 font-semibold text-emerald-700"
                          >
                            Chấp Thuận
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResolveAction(disc, DiscrepancyResolution.DISPUTE)}
                            className="btn-primary text-xs py-1 px-2.5"
                          >
                            Khiếu Nại
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Discrepancy Resolution Modal with Mandatory Reason */}
      <ConfirmDialog
        isOpen={!!resolvingItem}
        title={
          resolvingAction === DiscrepancyResolution.CONFIRMED
            ? 'Xác Nhận Chấp Thuận Chênh Lệch'
            : 'Mở Hồ Sơ Khiếu Nại Khoản Lệch'
        }
        message={`Xử lý khoản lệch ${resolvingItem?.discrepancy_amount.toLocaleString('vi-VN')} đ cho mã vận đơn ${resolvingItem?.tracking_code}.`}
        confirmLabel="Xác Nhận Xử Lý"
        cancelLabel="Hủy Bỏ"
        requireReason={true}
        onConfirm={handleConfirmResolution}
        onCancel={() => setResolvingItem(null)}
      />
    </div>
  );
};
