'use client';

import { CalendarClock } from 'lucide-react';
import { ClaimDeadlinePanel } from '@/features/claim-deadlines/ClaimDeadlinePanel';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function ClaimDeadlinePage() {
  return (
    <SessionScreen
      title="Tính hạn nộp khiếu nại & chứng từ bắt buộc"
      headerIcon={CalendarClock}
      discloseReference
      intro="Tính hạn khiếu nại từ chính sách đã phê duyệt theo lịch Việt Nam (UTC+07:00) và ghi nhận hạn kèm nguồn sự kiện vào hồ sơ khiếu nại."
    >
      {(token, onSessionInvalid) => (
        <ClaimDeadlinePanel token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
