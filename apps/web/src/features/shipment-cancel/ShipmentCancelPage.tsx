'use client';

import Link from 'next/link';
import React from 'react';
import { NotFoundPanel, RecordGate } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { checkShipment } from '@/features/tracking/tracking-api';
import { ShipmentCancelPanel } from './ShipmentCancelPanel';

/** `/shipments/{id}/cancel` (FEAT-SHP-06 Slice B, D11). */
export function ShipmentCancelPage({ shipmentId }: { shipmentId: string }) {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-5xl space-y-4 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Hủy vận đơn</h1>
        <Link
          href={`/shipments/${encodeURIComponent(shipmentId)}/tracking`}
          className="text-sm text-(--text-secondary) underline"
        >
          Xem hành trình vận đơn
        </Link>
      </header>
      {token ? (
        <RecordGate
          checkKey={`${token}:${shipmentId}`}
          check={(signal) => checkShipment(token, shipmentId, signal)}
          notFound={
            <NotFoundPanel
              message="Không tìm thấy vận đơn này trong cửa hàng của bạn."
              back={{ href: '/shipments', label: 'Về danh sách vận đơn' }}
            />
          }
        >
          <ShipmentCancelPanel
            key={`${token}:${shipmentId}`}
            shipmentId={shipmentId}
            token={token}
            onSignedOut={logout}
          />
        </RecordGate>
      ) : (
        <div
          role="alert"
          data-testid="cancel-signed-out"
          className="modern-card max-w-3xl space-y-2 p-5 text-sm"
        >
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Vận đơn không thay đổi.</p>
          <Link className="btn-secondary" href="/">
            Đăng nhập
          </Link>
        </div>
      )}
    </main>
  );
}
