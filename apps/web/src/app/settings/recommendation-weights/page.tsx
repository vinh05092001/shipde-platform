'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { RecommendationWeightsPanel } from '@/features/recommendation-weights/RecommendationWeightsPanel';

export default function RecommendationWeightsPage() {
  return (
    <SessionScreen
      title="Trọng số gợi ý hãng"
      intro="Thiết lập tỷ trọng giữa cước phí, tốc độ giao và độ tin cậy khi hệ thống xếp hạng hãng vận chuyển."
    >
      {(token, onSessionInvalid) => (
        <RecommendationWeightsPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
