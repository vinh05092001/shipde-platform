'use client';

import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { RateContractDocumentsPanel } from '@/features/rate-contracts/RateContractDocumentsPanel';

export default function RateContractDocumentsPage() {
  return (
    <SessionScreen
      title="Tài liệu hợp đồng cước vận chuyển"
      intro="Lưu trữ bản PDF hợp đồng riêng tư theo từng tài khoản vận chuyển để làm nguồn trích dẫn trang và điều khoản cho bảng giá đối soát."
      navigation={<RatesTabs current="documents" />}
    >
      {(token, onSessionInvalid) => (
        <RateContractDocumentsPanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
