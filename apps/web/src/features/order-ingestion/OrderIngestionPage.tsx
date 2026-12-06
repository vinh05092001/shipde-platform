'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { useAuth } from '@/context/AuthContext';
import { OrderFileIngestionPanel } from './OrderFileIngestionPanel';
import { OrderIngestionHistoryPanel } from './OrderIngestionHistoryPanel';
import { OrderIngestionPanel } from './OrderIngestionPanel';

type IngestionTab = 'send' | 'file' | 'history';

/** `/orders/ingestions` workspace body; reads ShellPermissions to gate submit tabs to `order:view_create`. */
export function OrderIngestionWorkspace({
  token,
  onSignedOut,
}: {
  token: string | null;
  onSignedOut: () => void;
}) {
  const shellPermissions = React.useContext(ShellPermissions);
  const canSubmit = shellPermissions === null || shellPermissions.includes('order:view_create');
  const [activeTab, setActiveTab] = useState<IngestionTab>('send');
  const effectiveTab: IngestionTab = canSubmit ? activeTab : 'history';
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Nhận đơn từ OMS/POS</h1>
        <p className="text-sm text-(--text-secondary)">
          {canSubmit
            ? 'Gửi một lô đơn xuất từ OMS/POS, nhận đơn từ tệp nguồn đã lưu hoặc tra cứu lịch sử các lô đã nhận. Mỗi đơn chỉ được tạo một lần theo mã đơn nguồn.'
            : 'Tra cứu lịch sử các lô đơn đã nhận từ OMS/POS. Tài khoản chỉ có quyền xem nên không thể gửi lô mới.'}
        </p>
      </header>
      {token ? (
        <div className="space-y-4">
          {canSubmit && (
            <div
              role="tablist"
              aria-label="Chế độ nhận đơn"
              className="flex flex-wrap gap-2 border-b border-(--border-subtle) pb-2"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'send'}
                data-testid="ingest-tab-send"
                className={
                  effectiveTab === 'send' ? 'btn-primary text-sm' : 'btn-secondary text-sm'
                }
                onClick={() => setActiveTab('send')}
              >
                Gửi lô đơn
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'file'}
                data-testid="ingest-tab-file"
                className={
                  effectiveTab === 'file' ? 'btn-primary text-sm' : 'btn-secondary text-sm'
                }
                onClick={() => setActiveTab('file')}
              >
                Nhận từ tệp nguồn
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'history'}
                data-testid="ingest-tab-history"
                className={
                  effectiveTab === 'history' ? 'btn-primary text-sm' : 'btn-secondary text-sm'
                }
                onClick={() => setActiveTab('history')}
              >
                Lịch sử lô đã nhận
              </button>
            </div>
          )}
          {effectiveTab === 'send' && (
            <OrderIngestionPanel key={token} token={token} onSignedOut={onSignedOut} />
          )}
          {effectiveTab === 'file' && (
            <OrderFileIngestionPanel key={token} token={token} onSignedOut={onSignedOut} />
          )}
          {effectiveTab === 'history' && (
            <OrderIngestionHistoryPanel key={token} token={token} onSignedOut={onSignedOut} />
          )}
        </div>
      ) : (
        <div
          role="alert"
          data-testid="ingest-signed-out"
          className="modern-card max-w-3xl space-y-2 p-5 text-sm"
        >
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập.</p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </main>
  );
}

/** `/orders/ingestions` (FEAT-SRC-02 Slice B send, B4 history, B5 stored file ingestion). */
export function OrderIngestionPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return <OrderIngestionWorkspace token={token} onSignedOut={logout} />;
}
