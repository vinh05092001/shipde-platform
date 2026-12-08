'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExpectedReturnsPanel } from '@/features/expected-returns/ExpectedReturnsPanel';

export default function ExpectedReturnsPage() {
  return (
    <SessionScreen title="Hoàn chờ nhập">
      {(token, onSessionInvalid) => (
        <ExpectedReturnsPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
