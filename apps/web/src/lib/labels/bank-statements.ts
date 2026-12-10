import type { components } from '@shipde/contracts';

type BankLine = components['schemas']['BankStatementLine'];

export const bankStatusLabels = {
  STAGED: 'Đã kiểm tra',
  BLOCKED: 'Bị chặn',
} satisfies Record<components['schemas']['BankStatementImport']['status'], string>;

export const bankLineLabels = {
  VALID: 'Hợp lệ',
  WARNING: 'Cảnh báo',
  ERROR: 'Có lỗi',
  CREDIT: 'Tiền vào',
  DEBIT: 'Tiền ra',
  BLOCKING: 'Lỗi chặn',
} satisfies Record<
  BankLine['status'] | NonNullable<BankLine['direction']> | BankLine['issues'][number]['severity'],
  string
>;

const fields = {
  transaction_id: 'Mã giao dịch',
  posted_at: 'Thời điểm ghi sổ',
  amount_vnd: 'Số tiền',
  direction: 'Chiều giao dịch',
  transfer_reference: 'Tham chiếu chuyển khoản',
  counterparty_name: 'Tên đối tác',
  row_structure: 'Cấu trúc dòng',
};

export const bankIssueLabels = {
  DUPLICATE_TRANSACTION: 'Giao dịch trùng',
  CONFLICTING_TRANSACTION: 'Cùng mã giao dịch nhưng khác nội dung',
  REQUIRED: 'Thiếu thông tin bắt buộc',
  EXTRA_COLUMNS: 'Thừa cột',
  INVALID_FORMAT: 'Sai định dạng',
  INVALID_DATE: 'Thời điểm ghi sổ không hợp lệ',
  INVALID_AMOUNT: 'Số tiền không hợp lệ',
  INVALID_VALUE: 'Giá trị không hợp lệ',
};

export function bankIssueLabel(kind: 'field' | 'code', value: string) {
  const labels: Readonly<Record<string, string>> = kind === 'field' ? fields : bankIssueLabels;
  if (Object.hasOwn(labels, value)) return { text: labels[value], muted: false };
  const identifier = kind === 'field' ? /^[a-z][a-z0-9_]{0,63}$/ : /^[A-Z][A-Z0-9_]{0,63}$/;
  return {
    text: identifier.test(value) ? value : kind === 'field' ? 'Thông tin khác' : 'Vấn đề khác',
    muted: true,
  };
}
