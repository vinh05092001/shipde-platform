'use client';

import { useParams } from 'next/navigation';
import { WaybillTrackingPanel } from '@/features/waybill-tracking/WaybillTrackingPanel';

export default function WaybillTrackingByCodePage() {
  const params = useParams<{ waybill?: string }>();
  const raw = typeof params?.waybill === 'string' ? params.waybill : '';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  return <WaybillTrackingPanel initialWaybill={decoded} />;
}
