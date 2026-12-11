'use client';

import { useEffect } from 'react';
import { PermissionGate } from '@/components/shell/PermissionGate';
import { readRoute, routeQuery } from '@/features/quote-comparison/route-model';

function LegacyEntry() {
  useEffect(() => {
    window.location.replace(
      '/shipping-options/compare?' + routeQuery(readRoute(window.location.search))
    );
  }, []);
  return <p role="status">Đang mở trang so sánh vận chuyển…</p>;
}
export default function LiveQuotesPage() {
  return (
    <PermissionGate
      title="So sánh vận chuyển"
      permission="shipment:quote_carrier"
      message="Bạn không có quyền tra cứu giá cước. Liên hệ chủ shop để được cấp quyền."
    >
      <LegacyEntry />
    </PermissionGate>
  );
}
