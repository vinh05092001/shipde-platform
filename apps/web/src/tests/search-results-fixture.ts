import type { SearchResultItem } from '@shipde/contracts';

export const ORDER_ID = '11111111-1111-4111-8111-111111111111';

export const SAMPLE_ITEMS: SearchResultItem[] = [
  {
    id: ORDER_ID,
    type: 'ORDER',
    title: 'Đơn hàng ORD-2026-001',
    subtitle: 'Khách hàng: Nguyễn Văn A | SĐT: 090****567',
    code: 'ORD-2026-001',
    status: 'MANUAL',
    url: `/orders/${ORDER_ID}`,
    metadata: {
      order_code: 'ORD-2026-001',
      recipient_name: 'Nguyễn Văn A',
      recipient_phone: '090****567',
      source_type: 'manual',
      cod_amount: '250000',
    },
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    type: 'WAYBILL',
    title: 'Vận đơn GHN882910422026 (GHN)',
    subtitle: 'Đơn gốc: ORD-2026-001 | Trạng thái: DELIVERED',
    code: 'GHN882910422026',
    status: 'DELIVERED',
    url: '/shipments/33333333-3333-4333-8333-333333333333',
    metadata: {
      tracking_code: 'GHN882910422026',
      order_code: 'ORD-2026-001',
      carrier_code: 'GHN',
      current_status: 'DELIVERED',
    },
  },
  {
    id: '55555555-5555-4555-8555-555555555555',
    type: 'BATCH',
    title: 'Bảng kê đối soát 55555555...',
    subtitle: 'Kỳ: 2026-10-01 - 2026-10-15 | Trạng thái: RECONCILED',
    code: 'adbf2026ec7100ab',
    status: 'RECONCILED',
    url: '/reconciliation/statements/55555555-5555-4555-8555-555555555555',
    metadata: {
      statement_id: '55555555-5555-4555-8555-555555555555',
      checksum: 'adbf2026ec7100ab8ace6f70a6c355c53d06d65ac11582b9e5cd053892c39675',
      total_rows: 2,
      status: 'RECONCILED',
    },
  },
  {
    id: '77777777-7777-4777-8777-777777777777',
    type: 'CASE',
    title: 'Ngoại lệ giao hàng (DELIVERY_FAIL)',
    subtitle: 'Vận đơn: GHN882910422026 | Trạng thái: CONTACTING',
    code: 'GHN882910422026',
    status: 'CONTACTING',
    url: '/exceptions/77777777-7777-4777-8777-777777777777',
    metadata: {
      case_kind: 'EXCEPTION',
      exception_type: 'DELIVERY_FAIL',
      tracking_code: 'GHN882910422026',
      status: 'CONTACTING',
    },
  },
  {
    id: '99999999-9999-4999-8999-999999999999',
    type: 'TRANSACTION',
    title: 'Giao dịch lệch đối soát (D1_WEIGHT)',
    subtitle: 'Vận đơn: GHN882910422026 | Số tiền lệch: 15.000 ₫ | Trạng thái: CONFIRMED',
    code: 'GHN882910422026',
    status: 'CONFIRMED',
    url: '/discrepancies/99999999-9999-4999-8999-999999999999',
    metadata: {
      tracking_code: 'GHN882910422026',
      discrepancy_type: 'D1_WEIGHT',
      amount: '15000',
      status: 'CONFIRMED',
    },
  },
];

export const CLAIM_RESULT: SearchResultItem = {
  id: '88888888-8888-4888-8888-888888888888',
  type: 'CASE',
  title: 'Hồ sơ khiếu nại (DAMAGED)',
  subtitle: 'Ticket: GHN-2026-042 | Trạng thái: IN_REVIEW',
  code: 'GHN-2026-042',
  status: 'IN_REVIEW',
  url: '/claims/cases/88888888-8888-4888-8888-888888888888',
  metadata: {
    case_kind: 'CLAIM',
    carrier_ticket: 'GHN-2026-042',
    claim_type: 'DAMAGED',
    status: 'IN_REVIEW',
  },
};
