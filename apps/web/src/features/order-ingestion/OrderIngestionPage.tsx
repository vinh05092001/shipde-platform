'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { OrderFileIngestionPanel } from './OrderFileIngestionPanel';
import { OrderIngestionHistoryPanel } from './OrderIngestionHistoryPanel';
import { OrderIngestionPanel } from './OrderIngestionPanel';

type IngestionTab = 'send' | 'file' | 'history';

/** `/orders/ingestions` (FEAT-SRC-02 Slice B send, B4 history, B5 stored file ingestion). */
export function OrderIngestionPage() {
  const { token, isHydrating, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<IngestionTab>('send');
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Nhận đơn từ OMS/POS</h1>
        <p className="text-sm text-(--text-secondary)">
          Gửi một lô đơn xuất từ OMS/POS, nhận đơn từ tệp nguồn đã lưu hoặc tra cứu lịch sử các lô
          đã nhận. Mỗi đơn chỉ được tạo một lần theo mã đơn nguồn.
        </p>
      </header>
      {token ? (
        <div className="space-y-4">
          <div
            role="tablist"
            aria-label="Chế độ nhận đơn"
            className="flex flex-wrap gap-2 border-b border-(--border-subtle) pb-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'send'}
              data-testid="ingest-tab-send"
              className={activeTab === 'send' ? 'btn-primary text-sm' : 'btn-secondary text-sm'}
              onClick={() => setActiveTab('send')}
            >
              Gửi lô đơn
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'file'}
              data-testid="ingest-tab-file"
              className={activeTab === 'file' ? 'btn-primary text-sm' : 'btn-secondary text-sm'}
              onClick={() => setActiveTab('file')}
            >
              Nhận từ tệp nguồn
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'history'}
              data-testid="ingest-tab-history"
              className={activeTab === 'history' ? 'btn-primary text-sm' : 'btn-secondary text-sm'}
              onClick={() => setActiveTab('history')}
            >
              Lịch sử lô đã nhận
            </button>
          </div>
          {activeTab === 'send' && (
            <OrderIngestionPanel key={token} token={token} onSignedOut={logout} />
          )}
          {activeTab === 'file' && (
            <OrderFileIngestionPanel key={token} token={token} onSignedOut={logout} />
          )}
          {activeTab === 'history' && (
            <OrderIngestionHistoryPanel key={token} token={token} onSignedOut={logout} />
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
