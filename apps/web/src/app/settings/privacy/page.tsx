'use client';

import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { RetentionPoliciesPanel } from '@/features/privacy-retention/RetentionPoliciesPanel';

export default function PrivacyRetentionPage() {
  return (
    <SessionScreen
      title="Chính sách lưu giữ & bảo mật dữ liệu"
      intro="Chủ cửa hàng thiết lập số ngày lưu giữ (30–3650 ngày) hoặc tắt tự động xóa cho từng nhóm dữ liệu cá nhân và tệp đính kèm."
    >
      {(token, onSessionInvalid) => (
        <RetentionPoliciesPanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
