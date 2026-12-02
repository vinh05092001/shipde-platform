'use client';

import React from 'react';
import { AlertTriangle, CheckCircle2, Info, Lock, LogIn, XCircle } from 'lucide-react';
import type { BadgeTone, StatusDisplay } from './import-state';

export const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]';

const TONE_CLASS: Record<BadgeTone, string> = {
  ok: 'badge-ok',
  warn: 'badge-warn',
  risk: 'badge-risk',
  info: 'badge-info',
};

function ToneIcon({ tone }: { tone: BadgeTone }) {
  const iconClass = 'h-3.5 w-3.5 shrink-0';
  switch (tone) {
    case 'ok':
      return <CheckCircle2 aria-hidden="true" className={iconClass} />;
    case 'warn':
      return <AlertTriangle aria-hidden="true" className={iconClass} />;
    case 'risk':
      return <XCircle aria-hidden="true" className={iconClass} />;
    default:
      return <Info aria-hidden="true" className={iconClass} />;
  }
}

export function StatusBadge({ display }: { display: StatusDisplay }) {
  return (
    <span className={TONE_CLASS[display.tone]}>
      <ToneIcon tone={display.tone} />
      <span>{display.label}</span>
    </span>
  );
}

export function ForbiddenNotice({ correlationId }: { correlationId?: string }) {
  return (
    <div
      role="alert"
      data-testid="imports-forbidden"
      className="space-y-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-4 text-sm text-[var(--status-risk-text)]"
    >
      <div className="flex items-start gap-2 font-semibold">
        <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>Không có quyền truy cập nhập dữ liệu chi nhánh</span>
      </div>
      <p className="text-[var(--text-primary)]">
        Tài khoản hiện tại thiếu quyền{' '}
        <span className="font-mono font-semibold">iam:shop_config</span> nên không thể xem lịch sử
        hoặc tải lên tệp nhập chi nhánh. Không có dữ liệu nào bị thay đổi; vui lòng liên hệ chủ shop
        để được cấp quyền.
      </p>
      {correlationId && (
        <p className="text-xs text-[var(--text-secondary)]">
          Mã tra cứu: <span className="font-mono">{correlationId}</span>
        </p>
      )}
    </div>
  );
}

export function SessionExpiredNotice({ correlationId }: { correlationId?: string }) {
  return (
    <div
      role="alert"
      data-testid="imports-unauthorized"
      className="space-y-3 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-4 text-sm text-[var(--text-primary)]"
    >
      <div className="flex items-start gap-2 font-semibold text-[var(--status-warn-text)]">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>Phiên đăng nhập đã hết hạn</span>
      </div>
      <p>
        Vui lòng đăng nhập lại để tiếp tục tải lên và xem kết quả nhập dữ liệu chi nhánh. Không có
        dữ liệu nào bị thay đổi.
      </p>
      {correlationId && (
        <p className="text-xs text-[var(--text-secondary)]">
          Mã tra cứu: <span className="font-mono">{correlationId}</span>
        </p>
      )}
      <div>
        <a href="/login" className={`btn-primary ${FOCUS_RING}`}>
          <LogIn aria-hidden="true" className="h-4 w-4" />
          <span>Đăng nhập lại</span>
        </a>
      </div>
    </div>
  );
}

export function ErrorNotice({
  testId,
  message,
  correlationId,
  onRetry,
}: {
  testId: string;
  message: string;
  correlationId?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className="space-y-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-4 text-sm text-[var(--status-risk-text)]"
    >
      <p className="font-medium">{message}</p>
      {correlationId && (
        <p className="text-xs text-[var(--text-secondary)]">
          Mã tra cứu: <span className="font-mono">{correlationId}</span>
        </p>
      )}
      {onRetry && (
        <div>
          <button type="button" className={`btn-secondary ${FOCUS_RING}`} onClick={onRetry}>
            Thử lại
          </button>
        </div>
      )}
    </div>
  );
}
