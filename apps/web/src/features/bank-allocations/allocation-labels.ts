import type { BankAllocationReversalInput } from '@shipde/contracts';

export const REASONS = {
  WRONG_AMOUNT: 'Sai số tiền',
  WRONG_BATCH: 'Nhầm đợt đối soát',
  WRONG_LINE: 'Nhầm dòng sao kê',
  DUPLICATE: 'Phân bổ trùng',
  OTHER: 'Lý do khác',
} satisfies Record<BankAllocationReversalInput['reason_code'], string>;
