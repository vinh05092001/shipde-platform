'use client';

import React from 'react';
import Link from 'next/link';
import { Lock, Truck } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';
import { ShipmentListScreen } from './ShipmentListScreen';

/** FEAT-SHP-08 Slice B `/shipments`: the shipment list page. The API decides who may read it. */
export function ShipmentListPage() {
  const { logout } = useAuth();
  const token = useStoredSessionToken();
  // Log out only while the refused session is still the stored one: a newer sign-in in another
  // tab must survive this tab's stale answer.
  const signIn = (refused: string) => () => {
    if (storedSessionToken() === refused) logout();
  };

  return (
    <main className="console-page console-stack min-w-0">
      <PageHeader
        icon={Truck}
        title="Danh sách vận đơn"
        description="Vận đơn của cửa hàng trong phạm vi kho và chi nhánh bạn được xem, mới nhất trước."
      />
      {token ? (
        <ShipmentListScreen key={token} token={token} onSignIn={signIn(token)} />
      ) : (
        <section
          role="alert"
          data-testid="shipment-list-signed-out"
          className="modern-card space-y-2 p-5"
        >
          <h2 className="flex items-center gap-2 font-semibold">
            <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
            Bạn chưa đăng nhập
          </h2>
          <p className="text-sm text-(--text-secondary)">Đăng nhập để xem danh sách vận đơn.</p>
          <Link
            href="/"
            className="btn-primary inline-flex h-10 items-center gap-2 rounded-md px-4"
            onClick={logout}
          >
            Đăng nhập
          </Link>
        </section>
      )}
    </main>
  );
}
