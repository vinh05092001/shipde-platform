'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { useAuth } from '@/context/AuthContext';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
        canSubmit ? (
          <Tabs
            value={activeTab}
            onValueChange={(value) => setActiveTab(value as IngestionTab)}
            className="gap-4"
          >
            <TabsList aria-label="Chế độ nhận đơn">
              <TabsTrigger value="send" data-testid="ingest-tab-send">
                Gửi lô đơn
              </TabsTrigger>
              <TabsTrigger value="file" data-testid="ingest-tab-file">
                Nhận từ tệp nguồn
              </TabsTrigger>
              <TabsTrigger value="history" data-testid="ingest-tab-history">
                Lịch sử lô đã nhận
              </TabsTrigger>
            </TabsList>
            <TabsContent value="send">
              <OrderIngestionPanel key={token} token={token} onSignedOut={onSignedOut} />
            </TabsContent>
            <TabsContent value="file">
              <OrderFileIngestionPanel key={token} token={token} onSignedOut={onSignedOut} />
            </TabsContent>
            <TabsContent value="history">
              <OrderIngestionHistoryPanel key={token} token={token} onSignedOut={onSignedOut} />
            </TabsContent>
          </Tabs>
        ) : (
          <OrderIngestionHistoryPanel key={token} token={token} onSignedOut={onSignedOut} />
        )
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
