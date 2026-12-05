'use client';

import React, { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportDetail } from './ImportDetail';
import { ImportHistory } from './ImportHistory';
import { ImportUploadForm } from './ImportUploadForm';
import { TemplateDownload } from './TemplateDownload';
import { useUploadSnapshot } from './upload-store';

export function ImportsScreen() {
  const { lock, owner } = useUploadSnapshot();
  const { logout } = useAuth();
  // D-B1c-1: the open import is bound to the session that opened it.
  const [open, setOpen] = useState<{ id: string; token: string } | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const openId = open && owner && open.token === owner.token ? open.id : null;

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
            {/* Clears the rejected session, then a full page load starts sign-in from scratch. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" onClick={logout} className={`btn-primary ${FOCUS_RING}`}>
              Đăng nhập lại
            </a>
          </Notice>
        )}
        {!lock && <TemplateDownload />}
        <ImportUploadForm />
        {!lock && (
          <ImportHistory
            onOpen={(id) => owner && setOpen({ id, token: owner.token })}
            refreshKey={historyRefresh}
          />
        )}
        {!lock && owner && openId && (
          <ImportDetail
            key={openId}
            id={openId}
            owner={owner}
            onClose={() => setOpen(null)}
            onMutated={() => setHistoryRefresh((n) => n + 1)}
          />
        )}
      </div>
    </div>
  );
}
