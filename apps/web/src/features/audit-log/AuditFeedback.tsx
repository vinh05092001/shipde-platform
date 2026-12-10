import React from 'react';
import { History, SearchX } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';

export function AuditEmpty({
  prefix,
  filtered,
  clear,
  refresh,
}: {
  prefix: string;
  filtered: boolean;
  clear: () => void;
  refresh: () => void;
}) {
  return (
    <EmptyState
      variant="plain"
      icon={filtered ? SearchX : History}
      testId={prefix + (filtered ? '-filtered-empty' : '-empty')}
      title={filtered ? 'Không có sự kiện nào khớp bộ lọc' : 'Chưa có sự kiện kiểm toán'}
      description={
        filtered
          ? 'Kiểm tra lại mã đã nhập hoặc xóa lọc để xem tất cả sự kiện.'
          : 'Các thao tác trong cửa hàng sẽ xuất hiện tại đây khi được ghi nhận.'
      }
      action={
        <button type="button" className="btn-secondary" onClick={filtered ? clear : refresh}>
          {filtered ? 'Xóa lọc' : 'Kiểm tra lại'}
        </button>
      }
    />
  );
}
