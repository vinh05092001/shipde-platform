import { Shield } from 'lucide-react';

export type SupportGrantContext = {
  shopName: string;
  canWrite: boolean;
  expiresAt: string;
};

const expiryTime = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Ho_Chi_Minh',
});

export function SupportGrantNotice({ grant, id }: { grant: SupportGrantContext; id?: string }) {
  return (
    <p
      id={id}
      className="flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
    >
      <Shield aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        Bạn đang kết nối thay cho cửa hàng <strong>{grant.shopName}</strong>
        {' · Quyền hỗ trợ: '}
        <strong>{grant.canWrite ? 'Được thao tác' : 'Chỉ xem'}</strong>
        {' · hết hạn lúc '}
        <time dateTime={grant.expiresAt}>{expiryTime.format(new Date(grant.expiresAt))}</time>
      </span>
    </p>
  );
}
