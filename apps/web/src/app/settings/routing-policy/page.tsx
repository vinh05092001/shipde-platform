'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { RoutingPolicyPanel } from '@/features/routing-policy/RoutingPolicyPanel';

export default function RoutingPolicyPage() {
  return (
    <SessionScreen
      title="Chính sách tự động chọn hãng"
      intro="Bật hoặc tắt tự động chọn hãng và chọn chiến lược ưu tiên mặc định cho cửa hàng."
    >
      {(token, onSessionInvalid) => (
        <RoutingPolicyPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
