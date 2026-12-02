'use client';

import React, { useCallback, useState } from 'react';
import type { ImportRequestError } from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportUploadForm } from './ImportUploadForm';

type Lock = { kind: 'forbidden' | 'session'; correlationId?: string };

export function ImportsScreen() {
  const [lock, setLock] = useState<Lock | null>(null);

  // A 403 is about the user, not the request: once forbidden, nothing unlocks the screen.
  const settle = useCallback(
    (next: Lock) =>
      setLock((prev) =>
        prev?.kind !== 'forbidden' || (next.kind === 'forbidden' && !prev.correlationId)
          ? next
          : prev
      ),
    []
  );
  // Locks on the status line, before the body, even if the request is later abandoned.
  const onStatus = useCallback(
    (status: number) => {
      if (status === 403) settle({ kind: 'forbidden' });
    },
    [settle]
  );
  const onAuthError = useCallback(
    (error: ImportRequestError) => {
      if (error.status !== 401 && error.status !== 403) return false;
      const kind = error.status === 403 ? 'forbidden' : 'session';
      settle({ kind, correlationId: error.correlationId });
      return true;
    },
    [settle]
  );

  return (
    <div data-testid="imports-screen" className="min-h-screen bg-[var(--bg-app)] px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)]">
        <header className="space-y-1 border-b border-[var(--border-subtle)] pb-4">
          <h1 className="text-xl font-bold">Nhập dữ liệu chi nhánh</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Tải lên tệp CSV chi nhánh và xem kết quả kiểm tra trước khi áp dụng.
          </p>
        </header>
        {lock?.kind === 'forbidden' && (
          <Notice
            testId="imports-forbidden"
            title="Không có quyền nhập dữ liệu chi nhánh"
            correlationId={lock.correlationId}
          >
            <p>
              Tài khoản cần quyền <span className="font-mono">iam:shop_config</span>. Không có dữ
              liệu nào bị thay đổi; hãy liên hệ chủ shop để được cấp quyền.
            </p>
          </Notice>
        )}
        {lock?.kind === 'session' && (
          <Notice
            testId="imports-unauthorized"
            title="Phiên đăng nhập đã hết hạn"
            correlationId={lock.correlationId}
          >
            <p>Đăng nhập lại để tiếp tục. Không có dữ liệu nào bị thay đổi.</p>
            {/* A full page load on purpose: signing in again starts from a clean session. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" className={`btn-primary ${FOCUS_RING}`}>
              Đăng nhập lại
            </a>
          </Notice>
        )}
        <ImportUploadForm locked={lock !== null} onStatus={onStatus} onAuthError={onAuthError} />
      </div>
    </div>
  );
}
