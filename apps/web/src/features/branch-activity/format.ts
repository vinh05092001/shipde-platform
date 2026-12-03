import type { BranchActivityItem, BranchActivityState } from '@shipde/contracts';

export const ACTION_LABELS: Record<BranchActivityItem['action'], string> = {
  BRANCH_CREATED: 'Tạo chi nhánh',
  BRANCH_UPDATED: 'Cập nhật chi nhánh',
  BRANCH_ACTIVATED: 'Kích hoạt chi nhánh',
  BRANCH_DEACTIVATED: 'Tạm ngưng chi nhánh',
};

/** How much of the change the recorded evidence can show (A1 `change`). */
export const CHANGE_NOTES: Record<BranchActivityItem['change'], string | null> = {
  created: 'Tạo mới, không có trạng thái trước đó.',
  recorded: null,
  partial: 'Chỉ hiển thị một phần: bằng chứng ghi nhận của các trường còn lại không hợp lệ.',
  protected: 'Thay đổi các trường được bảo vệ, không hiển thị chi tiết.',
  unavailable: 'Không có bằng chứng thay đổi được ghi nhận.',
  unchanged: 'Giá trị ghi nhận trước và sau như nhau.',
};

const BUSINESS_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** Recorded UTC event time shown in the business timezone (Asia/Ho_Chi_Minh). */
export function formatOccurredAt(iso: string): string {
  return `${BUSINESS_TIME.format(new Date(iso))} (giờ Việt Nam)`;
}

const STATUS_LABELS = { ACTIVE: 'Đang hoạt động', INACTIVE: 'Tạm ngưng' } as const;

export interface FieldChange {
  field: string;
  before: string | null;
  after: string;
}

function describe(state: BranchActivityState, key: keyof BranchActivityState): string | null {
  if (key === 'status') return state.status ? STATUS_LABELS[state.status] : null;
  if (state.is_default === undefined) return null;
  return state.is_default ? 'Mặc định' : 'Không mặc định';
}

/** Disclosed field changes, in a fixed order. `before` is null when no prior value was recorded. */
export function fieldChanges(item: BranchActivityItem): FieldChange[] {
  if (!item.after) return [];
  const fields: [keyof BranchActivityState, string][] = [
    ['status', 'Trạng thái'],
    ['is_default', 'Chi nhánh mặc định'],
  ];
  const changes: FieldChange[] = [];
  for (const [key, field] of fields) {
    const after = describe(item.after, key);
    if (after === null) continue;
    changes.push({ field, before: item.before ? describe(item.before, key) : null, after });
  }
  return changes;
}
