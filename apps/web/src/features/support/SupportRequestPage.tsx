'use client';

import Link from 'next/link';
import React, { useCallback, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { SignedOutNotice } from './SignedOutNotice';
import { SupportReopenBox } from './SupportReopenBox';
import { SupportReplyBox } from './SupportReplyBox';
import { SupportRequestDetail } from './SupportRequestDetail';
import { SupportThread } from './SupportThread';

/** `/support/{id}` (SCR-SUP-03): the ticket, its thread and the reply box. */
export function SupportRequestPage({ id }: { id: string }) {
  const { token, isHydrating, logout } = useAuth();
  // A sent reply (or a resolved refusal) reads the ticket and the thread again.
  const [revision, setRevision] = useState(0);
  const changed = useCallback(() => setRevision((n) => n + 1), []);
  if (isHydrating) return null;
  return (
    <div className="flex flex-col gap-4">
      <Link href="/support" className="text-sm underline">
        Quay lại danh sách yêu cầu
      </Link>
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Yêu cầu hỗ trợ</h1>
      {token ? (
        <SupportRequestDetail id={id} token={token} onSignedOut={logout} revision={revision}>
          {(ticket) => (
            <>
              <SupportThread key={revision} ticketId={id} token={token} onSignedOut={logout} />
              <SupportReplyBox
                ticketId={id}
                token={token}
                resolved={ticket.status === 'RESOLVED'}
                onSignedOut={logout}
                onChanged={changed}
              />
              {ticket.status === 'RESOLVED' && typeof ticket.version === 'number' && (
                <SupportReopenBox
                  ticketId={id}
                  version={ticket.version}
                  token={token}
                  onSignedOut={logout}
                  onReopened={changed}
                />
              )}
            </>
          )}
        </SupportRequestDetail>
      ) : (
        <SignedOutNotice action="xem yêu cầu hỗ trợ" />
      )}
    </div>
  );
}
