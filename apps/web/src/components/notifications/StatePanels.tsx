'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle as WarningIcon, Lock, MailWarning } from 'lucide-react';
import type { NotificationApiError } from './notifications-api';

export const CENTER_PATH = '/settings/notifications';

export const CollapseTechnicalReferences = React.createContext(false);

export function TechnicalDetails({ children }: { children: React.ReactNode }) {
  return (
    <details className="min-w-0 text-xs text-(--text-secondary)">
      <summary className="w-fit cursor-pointer py-1">Chi tiết kỹ thuật</summary>
      {children}
    </details>
  );
}

export function CorrelationId({
  value,
  disclosure = false,
}: {
  value: string | null;
  disclosure?: boolean;
}) {
  const collapsible = React.useContext(CollapseTechnicalReferences) || disclosure;
  if (!value) return null;
  const reference = (
    <p className="text-xs text-(--text-secondary)">
      Mã tra cứu: <code className="font-mono break-all">{value}</code>
    </p>
  );
  return collapsible ? <TechnicalDetails>{reference}</TechnicalDetails> : reference;
}

export function LoadingPanel({ label }: { label: string }) {
  return (
    <div role="status" className="modern-card space-y-3 p-5">
      <span className="sr-only">{label}</span>
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className="h-16 animate-pulse rounded-lg bg-(--bg-subtle)"
        />
      ))}
    </div>
  );
}

export function SignInPanel({ onSignIn }: { onSignIn?: () => void }) {
  return (
    <section
      role="alert"
      data-testid="state-unauthenticated"
      className="modern-card space-y-3 p-6 text-center"
    >
      <Lock aria-hidden="true" className="mx-auto h-8 w-8 text-(--status-warn-text)" />
      <h2 className="font-semibold">Bạn cần đăng nhập lại</h2>
      <p className="text-sm text-(--text-secondary)">
        Bạn chưa đăng nhập hoặc phiên đã hết hạn. Đăng nhập để tiếp tục.
      </p>
      <Link href="/" className="btn-primary" onClick={onSignIn}>
        Đăng nhập
      </Link>
    </section>
  );
}

export function ForbiddenPanel({
  message,
  correlationId = null,
  links,
  onRetry,
}: {
  message: string;
  correlationId?: string | null;
  links: { href: string; label: string }[];
  onRetry?: () => void;
}) {
  return (
    <section
      role="alert"
      data-testid="state-forbidden"
      className="modern-card space-y-3 p-6 text-center"
    >
      <Lock aria-hidden="true" className="mx-auto h-8 w-8 text-(--status-warn-text)" />
      <h2 className="font-semibold">Bạn không có quyền xem nội dung này (403)</h2>
      <p className="text-sm text-(--text-secondary)">{message}</p>
      <CorrelationId value={correlationId} />
      <div className="flex flex-wrap justify-center gap-2">
        {links.map((link) => (
          <Link key={link.href} href={link.href} className="btn-secondary">
            {link.label}
          </Link>
        ))}
        {onRetry && (
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Kiểm tra lại quyền
          </button>
        )}
      </div>
    </section>
  );
}

/** A record id that does not exist (404 or malformed): no action form, only a way back. */
export function NotFoundPanel({
  message,
  correlationId = null,
  back,
}: {
  message: string;
  correlationId?: string | null;
  back: { href: string; label: string };
}) {
  return (
    <section
      role="alert"
      data-testid="state-record-not-found"
      className="modern-card space-y-3 p-6 text-center"
    >
      <h2 className="font-semibold">Không tìm thấy hồ sơ (404)</h2>
      <p className="text-sm text-(--text-secondary)">{message}</p>
      <CorrelationId value={correlationId} />
      <Link href={back.href} className="btn-secondary">
        {back.label}
      </Link>
    </section>
  );
}

export type RecordCheck = 'found' | 'missing' | 'unknown';

/**
 * Loads the record before its action form: `missing` shows `notFound`, while `found` and
 * `unknown` (403, network, …) render `children`, which keep handling those answers themselves.
 * `checkKey` names the record and session; a new key runs the check again.
 */
export function RecordGate({
  checkKey,
  check,
  notFound,
  children,
}: {
  checkKey: string;
  check: (signal: AbortSignal) => Promise<RecordCheck>;
  notFound: React.ReactNode;
  children: React.ReactNode;
}) {
  const [result, setResult] = useState<{ key: string; value: RecordCheck } | null>(null);
  const checkRef = useRef(check);
  useEffect(() => {
    checkRef.current = check;
  });
  useEffect(() => {
    const controller = new AbortController();
    checkRef
      .current(controller.signal)
      .catch((): RecordCheck => 'unknown')
      .then((value) => {
        if (!controller.signal.aborted) setResult({ key: checkKey, value });
      });
    return () => controller.abort();
  }, [checkKey]);
  if (result?.key !== checkKey) return <LoadingPanel label="Đang tải hồ sơ" />;
  return <>{result.value === 'missing' ? notFound : children}</>;
}

export function ErrorPanel({
  title,
  error,
  busy = false,
  onRetry,
}: {
  title: string;
  error: Pick<NotificationApiError, 'message' | 'correlationId'>;
  busy?: boolean;
  onRetry: () => void;
}) {
  return (
    <section role="alert" data-testid="state-error" className="modern-card space-y-3 p-6">
      <h2 className="flex items-center gap-2 font-semibold">
        <WarningIcon aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />
        {title}
      </h2>
      <p className="text-sm text-(--text-secondary)">{error.message}</p>
      <CorrelationId value={error.correlationId} />
      <button type="button" className="btn-secondary" disabled={busy} onClick={onRetry}>
        {busy ? 'Đang tải…' : 'Thử lại'}
      </button>
    </section>
  );
}

/** D3: email cannot be changed or verified in the app yet, so there is no resend button here. */
export function EmailUnusableNotice({ onProfile = false }: { onProfile?: boolean }) {
  return (
    <section
      role="status"
      data-testid="email-unusable"
      className="flex items-start gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
    >
      <MailWarning
        aria-hidden="true"
        className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
      />
      <div className="space-y-1">
        <p className="font-semibold">Email của bạn chưa dùng được để nhận thông báo</p>
        <p>
          Tài khoản chưa có email hoặc email chưa được xác minh, nên hệ thống không gửi email thông
          báo. Thông báo bắt buộc vẫn hiện trong ứng dụng. Email bắt buộc đã bỏ qua sẽ không được
          gửi lại.
        </p>
        {onProfile ? (
          <p>
            Hiện bạn chưa thể tự đổi hoặc xác minh email tại đây. Hãy liên hệ quản trị viên để được
            hỗ trợ.
          </p>
        ) : (
          <Link href="/settings/profile" className="font-semibold underline">
            Xem email trong hồ sơ
          </Link>
        )}
      </div>
    </section>
  );
}
