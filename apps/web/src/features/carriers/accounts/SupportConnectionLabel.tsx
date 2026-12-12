import type { CarrierAccountSummary } from './api';

export function supportConnectionLabel(
  value: NonNullable<CarrierAccountSummary['connected_by_support']>
) {
  const at = new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date(value.connected_at));
  return ['Kết nối bởi nhân viên ShipDe', value.staff_name, 'lúc', at].filter(Boolean).join(' ');
}

export function SupportConnectionLabel({
  value,
}: {
  value: CarrierAccountSummary['connected_by_support'];
}) {
  return value ? (
    <span className="block whitespace-normal text-xs text-(--text-secondary)">
      {supportConnectionLabel(value)}
    </span>
  ) : null;
}
