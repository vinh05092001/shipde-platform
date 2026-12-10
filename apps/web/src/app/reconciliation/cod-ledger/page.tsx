'use client';

import React from 'react';
import { BookOpen } from 'lucide-react';
import { CodLedgerList } from '@/features/cod-ledger/CodLedgerList';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function CodLedgerPage() {
  return (
    <SessionScreen title="Sổ COD" headerIcon={BookOpen} discloseReference>
      {(token, onSessionInvalid) => (
        <CodLedgerList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
