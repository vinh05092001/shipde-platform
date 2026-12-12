'use client';

import { readBrowserSession } from '@/lib/session-transport';
import Link from 'next/link';
import React, { useCallback, useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { dropOtherBulkSessions } from '../shipment-bulk-create/bulk-store';
import { SelectForBulk } from '../shipment-bulk-create/SelectForBulk';
import { CreateSection } from '../shipment-create/CreateSection';
import type { ComparisonChoice } from '../shipment-create/comparison-choice';
import { dropOtherCommandSessions } from '../shipment-create/create-store';
import { UpdateSection } from '../shipment-update/UpdateSection';
import { DraftSection } from './DraftSection';
import { dropOtherSessions } from './frozen-store';

/** The session the next request in this tab would carry; logout() removes it before re-render. */
function liveToken(): string | null {
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
}

/** `/shipment-drafts/{id}` (SCR-SHIP-01 draft section, create and update actions). */
export function ShipmentDraftPage({
  id,
  choice,
}: {
  id: string;
  choice?: ComparisonChoice | null;
}) {
  const { token, isHydrating, logout } = useAuth();
  // A 401 signs out only if it answered the session still stored; a stale tab's 401 must not
  // end a newer sign-in.
  const onExpired = useCallback(() => {
    if (token && liveToken() === token) logout();
  }, [token, logout]);
  // Signed out: no frozen save of the ended session is kept for a later sign-in (D13e, f).
  useEffect(() => {
    if (isHydrating || token) return;
    dropOtherSessions(null);
    dropOtherCommandSessions(null);
    dropOtherBulkSessions(null);
  }, [isHydrating, token]);
  if (isHydrating) return null;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Chi tiết vận đơn</h1>
      {token ? (
        // Remounted per session, so nothing typed or locked in one session reaches another.
        <>
          <DraftSection
            key={token}
            id={id}
            token={token}
            onExpired={onExpired}
            action={(context) => (
              <>
                <CreateSection
                  key={context.draft.id}
                  token={token}
                  choice={choice}
                  onExpired={onExpired}
                  {...context}
                />
                {/* FEAT-SHP-03 Slice B (D15): add this draft to the bulk send selection. */}
                <SelectForBulk
                  key={`bulk-${context.draft.id}`}
                  token={token}
                  draft={context.draft}
                  ready={context.ready}
                />
                {/* FEAT-SHP-05 Slice B (D13): update a shipment the carrier created. */}
                {context.draft.status === 'CREATED' && (
                  <UpdateSection
                    key={`update-${context.draft.id}`}
                    token={token}
                    onExpired={onExpired}
                    draft={context.draft}
                    refresh={context.refresh}
                  />
                )}
              </>
            )}
          />
          {/* FEAT-SHP-04 Slice B (D10a): a waybill booked in the carrier portal or by hand. */}
          <Link
            className="btn-secondary self-start"
            href={`/shipment-drafts/${encodeURIComponent(id)}/waybill-link`}
            data-testid="draft-waybill-link"
          >
            Liên kết vận đơn đã tạo trên cổng hãng
          </Link>
        </>
      ) : (
        <div role="alert" data-testid="draft-signed-out" className="max-w-3xl space-y-2 text-sm">
          <p>Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập. Đăng nhập lại để sửa bản nháp.</p>
          <Link className="btn-secondary" href="/" onClick={logout}>
            Đăng nhập
          </Link>
        </div>
      )}
    </div>
  );
}
