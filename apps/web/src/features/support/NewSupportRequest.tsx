'use client';

import React, { useEffect, useMemo, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { isStoredSession } from './draft-store';
import { SupportRequestDetail } from './SupportRequestDetail';
import { SupportRequestForm } from './SupportRequestForm';
import { SignedOutNotice } from './SignedOutNotice';
import { useSupportCreate } from './useSupportCreate';

/**
 * `/support/new` (SCR-SUP-02). A created ticket opens in place and the address bar moves to
 * `/support/{id}`, so a reload reads it back from the API. Success is shown only after the 201.
 */
export function NewSupportRequest() {
  const { token, user, merchant, isHydrating, logout } = useAuth();
  const userId = user?.id;
  const merchantId = merchant?.id;
  const owner = useMemo(
    () => (token && userId && merchantId ? { token, merchantId, userId } : null),
    [token, userId, merchantId]
  );
  const create = useSupportCreate(token, owner, logout);
  const created = create.created;
  const discarded = useRef<string | null>(null);

  useEffect(() => {
    if (!created || discarded.current === created.id) return;
    // sendCreate already cleared the local draft text when the 201 arrived (round 10). The address
    // bar moves only while this session is still the stored one at this moment (D8): another tab
    // may have signed in after the answer was committed.
    if (!owner || !isStoredSession(owner)) return;
    discarded.current = created.id;
    window.history.replaceState(null, '', `/support/${encodeURIComponent(created.id)}`);
  }, [created, owner]);

  if (isHydrating) return null;
  return (
    <div className="flex flex-col gap-4">
      <header className="space-y-1">
        <h1 className="text-lg font-semibold text-[var(--text-primary)]">Gửi yêu cầu hỗ trợ</h1>
        <p className="max-w-3xl text-sm text-[var(--text-secondary)]">
          Mô tả vấn đề kỹ thuật hoặc vận hành cần đội ngũ Ship Dễ trợ giúp.
        </p>
      </header>
      {!token && <SignedOutNotice action="gửi yêu cầu hỗ trợ" />}
      {created && token ? (
        <>
          <p
            role="status"
            aria-live="polite"
            data-testid="support-created"
            className="text-sm text-[var(--status-ok-text)]"
          >
            Yêu cầu hỗ trợ đã được tạo thành công. Mã tra cứu:{' '}
            <span className="font-mono">{created.correlationId}</span>
          </p>
          <SupportRequestDetail id={created.id} token={token} onSignedOut={logout} focusHeading />
        </>
      ) : (
        <SupportRequestForm create={create} owner={owner} onSignedOut={logout} />
      )}
    </div>
  );
}
