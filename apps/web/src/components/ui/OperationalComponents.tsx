'use client';

import React, { useId, useState } from 'react';
import { Copy, Check, Info, ShieldAlert, AlertTriangle, ExternalLink } from 'lucide-react';
import { ShipmentStatus, CarrierCapabilityTier } from '@/types/domain';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState as SharedEmptyState } from '@/components/ui/EmptyState';

// ============================================================================
// 1. Money Component (Tabular Figures, Precise Formatting)
// ============================================================================
interface MoneyProps {
  amount: number | bigint;
  state?: 'confirmed' | 'pending' | 'estimated';
  showSign?: boolean;
  className?: string;
}

export const Money: React.FC<MoneyProps> = ({
  amount,
  state = 'confirmed',
  showSign = false,
  className = '',
}) => {
  const num = Number(amount) || 0;
  const isNegative = num < 0;
  const absNum = Math.abs(num);
  const formatted = absNum.toLocaleString('vi-VN') + ' đ';

  const signStr = isNegative ? '- ' : showSign && num > 0 ? '+ ' : '';

  let stateStyle = 'font-mono tabular-nums text-right ';
  if (state === 'confirmed') {
    stateStyle += isNegative ? 'text-rose-600 font-bold' : 'text-slate-900 font-semibold';
  } else if (state === 'pending') {
    stateStyle += 'text-slate-500 italic';
  } else if (state === 'estimated') {
    stateStyle += 'text-slate-500 italic';
  }

  return (
    <span
      className={`${stateStyle} ${className}`}
      title={state !== 'confirmed' ? `Trạng thái: ${state}` : undefined}
    >
      {signStr}
      {formatted}
    </span>
  );
};

// ============================================================================
// 2. TrackingCode Component (1-Touch Copy with Immediate Visual Feedback)
// ============================================================================
interface TrackingCodeProps {
  code: string;
  onClick?: () => void;
  className?: string;
}

export const TrackingCode: React.FC<TrackingCodeProps> = ({ code, onClick, className = '' }) => {
  // 'copied' only after the clipboard write resolves; a refused write says so instead.
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    const done = (result: 'copied' | 'failed') => {
      setCopied(result);
      setTimeout(() => setCopied('idle'), 2000);
    };
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(code))
      .then(
        () => done('copied'),
        () => done('failed')
      );
  };

  return (
    <span
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 font-mono text-[13px] font-bold text-slate-900 hover:text-[#c23807] cursor-pointer group select-all transition-colors ${className}`}
      title="Bấm để sao chép hoặc mở chi tiết hành trình"
    >
      <span>{code}</span>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`Sao chép mã ${code}`}
        className="text-slate-400 hover:text-[#c23807] p-1 rounded-md transition"
        title={copied === 'copied' ? 'Đã sao chép mã' : 'Sao chép mã'}
      >
        {copied === 'copied' ? (
          <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
        ) : (
          <Copy
            className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
            aria-hidden="true"
          />
        )}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {copied === 'copied' ? 'Đã sao chép' : copied === 'failed' ? 'Chưa sao chép được' : ''}
      </span>
    </span>
  );
};

// ============================================================================
// 3. StatusBadge Component (Vietnamese Business Language)
// ============================================================================
interface StatusBadgeProps {
  status: ShipmentStatus | string;
  className?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, className = '' }) => {
  const s = String(status).toUpperCase();

  let tone: BadgeTone = 'info';
  let label = 'Chưa rõ trạng thái';

  if (
    s === 'DELIVERED' ||
    s === 'RESOLVED' ||
    s === 'MATCHED' ||
    s === 'ACCEPTED' ||
    s === 'ACTIVE'
  ) {
    tone = 'ok';
    if (s === 'DELIVERED') label = 'Giao Thành Công';
    else if (s === 'RESOLVED') label = 'Đã Đối Soát';
    else if (s === 'MATCHED') label = 'Đã Khớp Mã';
    else if (s === 'ACCEPTED') label = 'Hãng đã chấp thuận';
    else if (s === 'ACTIVE') label = 'Đang hoạt động';
  } else if (s === 'OUT_FOR_DELIVERY') {
    tone = 'warn';
    label = 'Đang Giao Hàng';
  } else if (s === 'IN_TRANSIT') {
    tone = 'info';
    label = 'Đang Trung Chuyển';
  } else if (s === 'PICKING' || s === 'PICKED' || s === 'READY_TO_PICK' || s === 'CREATED') {
    tone = 'info';
    label = s === 'PICKED' ? 'Đã Lấy Hàng' : 'Chờ Lấy Hàng';
  } else if (s === 'RETURNING') {
    tone = 'warn';
    label = 'Đang chuyển hoàn';
  } else if (s === 'STUCK_IN_TRANSIT') {
    tone = 'warn';
    label = 'Đọng trung chuyển';
  } else if (s === 'RETURNED') {
    tone = 'info';
    label = 'Đã Nhập Hoàn Kho';
  } else if (s === 'DRAFT') {
    tone = 'neutral';
    label = 'Bản Nháp';
  } else if (s === 'CANCELLED') {
    tone = 'neutral';
    label = 'Đã Hủy';
  } else if (
    s.includes('FAIL') ||
    s.includes('DISPUTE') ||
    s.includes('REJECTED') ||
    s.includes('DAMAGED') ||
    s.includes('LOST') ||
    s.startsWith('D')
  ) {
    tone = 'risk';
    if (s === 'DELIVERY_FAIL') label = 'Giao Thất Bại';
    else if (s === 'DISPUTED') label = 'Đang Khiếu Nại';
    else if (s === 'DAMAGED') label = 'Hàng Hư Hỏng';
    else if (s === 'LOST') label = 'Thất Lạc Hàng';
    else if (s === 'D1_WEIGHT') label = 'Lệch Cân Tính Phí';
    else if (s === 'D2_FREIGHT') label = 'Lệch Cước Hợp Đồng';
    else if (s === 'D4_DUPLICATE' || s.includes('D4')) label = 'Trừ Cước Trùng';
    else if (s === 'D5_COD_MISMATCH' || s.includes('D5')) label = 'Lệch Tiền COD';
    else if (s === 'D6_OVERDUE_COD' || s.includes('D6')) label = 'COD Quá Hạn';
    else if (s === 'D7_MISSING' || s.includes('D7')) label = 'Thiếu Dòng Sao Kê';
  } else if (
    s.includes('DELAY') ||
    s.includes('PENDING') ||
    s.includes('OPEN') ||
    s.includes('ASSIGNED') ||
    s.includes('SUBMITTED')
  ) {
    tone = 'warn';
    if (s === 'PICKUP_DELAY') label = 'Chậm Lấy Hàng';
    else if (s === 'OPEN') label = 'Chờ Xử Lý';
    else if (s === 'ASSIGNED') label = 'Đã Phân Công';
    else if (s === 'SUBMITTED') label = 'Đã Gửi Hãng';
    else if (s === 'PENDING' || s === 'PENDING_REVIEW') label = 'Chờ duyệt';
  } else if (s.includes('REATTEMPT')) {
    tone = 'info';
    label = 'Đã Gửi Lệnh Giao Lại';
  }

  return (
    <Badge tone={tone} className={className} data-tone={tone}>
      <span aria-hidden="true" className="status-dot" />
      <span>{label}</span>
    </Badge>
  );
};

// ============================================================================
// 4. AutomationBadge Component (Clear Operational Description)
// ============================================================================
interface AutomationBadgeProps {
  tier: CarrierCapabilityTier | 'L2' | 'L1' | 'L0';
  carrierCode?: string;
  className?: string;
}

export const AutomationBadge: React.FC<AutomationBadgeProps> = ({
  tier,
  carrierCode = '',
  className = '',
}) => {
  const t = String(tier).toUpperCase();

  if (t === 'L2' || t.includes('EXECUTE')) {
    return (
      <span
        className={`badge-ok font-semibold text-xs ${className}`}
        title="Tự động gọi API hãng trực tiếp"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
        <span>{carrierCode ? `${carrierCode} · ` : ''}Tự Động Qua API</span>
      </span>
    );
  }

  if (t === 'L1' || t.includes('ASSIST')) {
    return (
      <span
        className={`badge-warn font-semibold text-xs ${className}`}
        title="Tạo hồ sơ chuẩn mẫu để nhân viên dán lên cổng hãng"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-600" />
        <span>{carrierCode ? `${carrierCode} · ` : ''}Hỗ Trợ Cổng Hãng</span>
      </span>
    );
  }

  return (
    <span
      className={`badge-info font-medium text-xs ${className}`}
      title="Thao tác hoàn toàn thủ công"
    >
      <span>{carrierCode ? `${carrierCode} · ` : ''}Thủ Công</span>
    </span>
  );
};

// ============================================================================
// 5. EmptyState Component (Clean & Helpful)
// ============================================================================
interface EmptyStateProps {
  title: string;
  description?: string;
  reason?: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  title,
  description,
  reason,
  actionLabel,
  onAction,
  icon,
}) => (
  // The shared EmptyState primitive; a custom icon node keeps its own rendering.
  <SharedEmptyState
    icon={Info}
    iconNode={icon}
    title={title}
    description={description || reason}
    action={
      actionLabel && onAction ? (
        <Button type="button" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : undefined
    }
  />
);

// ============================================================================
// 6. ConfirmDialog Modal (Focus Trapped, Accessible)
// ============================================================================
interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message?: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDanger?: boolean;
  requireReason?: boolean;
  onConfirm: (reason: string) => void;
  onCancel?: () => void;
  onClose?: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  description,
  confirmLabel = 'Xác Nhận',
  cancelLabel = 'Hủy Bỏ',
  isDanger = false,
  requireReason = false,
  onConfirm,
  onCancel,
  onClose,
}) => {
  const handleClose = () => {
    if (onCancel) onCancel();
    if (onClose) onClose();
  };
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();

  const handleConfirm = () => {
    if (requireReason && !reason.trim()) {
      setError('Vui lòng nhập lý do giải trình bắt buộc.');
      return;
    }
    setError(null);
    onConfirm(reason);
    setReason('');
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent size="sm" closeLabel={cancelLabel}>
        <DialogHeader className="flex-row items-start gap-3">
          <span
            aria-hidden="true"
            className={
              isDanger
                ? 'grid size-10 shrink-0 place-items-center rounded-xl bg-(--status-risk-bg) text-(--status-risk-text)'
                : 'grid size-10 shrink-0 place-items-center rounded-xl bg-(--surface-brand) text-(--primary)'
            }
          >
            {isDanger ? <ShieldAlert className="size-5" /> : <AlertTriangle className="size-5" />}
          </span>
          <div className="min-w-0">
            <DialogTitle>{title}</DialogTitle>
            {(message || description) && (
              <DialogDescription className="mt-0.5">{message || description}</DialogDescription>
            )}
          </div>
        </DialogHeader>

        {requireReason && (
          <DialogBody className="space-y-1.5">
            <label htmlFor={reasonId} className="block text-sm font-semibold">
              Lý do giải trình (bắt buộc theo quy tắc tài chính)
            </label>
            <textarea
              id={reasonId}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Nhập chi tiết căn cứ giải trình..."
              className="modern-input h-20 resize-none"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${reasonId}-error` : undefined}
              autoFocus
            />
            {error && (
              <p
                id={`${reasonId}-error`}
                role="alert"
                className="text-meta font-semibold text-(--status-risk-text)"
              >
                {error}
              </p>
            )}
          </DialogBody>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={onCancel ?? handleClose}>
            {cancelLabel}
          </Button>
          <Button variant={isDanger ? 'destructive-solid' : 'default'} onClick={handleConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
