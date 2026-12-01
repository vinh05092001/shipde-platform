import { NOTIFICATION_MATRIX_RULES, NotificationOutboxEnvelope } from '@shipde/contracts';

export function buildSafeNotificationSnapshot(envelope: NotificationOutboxEnvelope): {
  title: string;
  body: string;
  linkPath: string;
} {
  const rule = NOTIFICATION_MATRIX_RULES[envelope.event];
  const src = envelope.source;
  const title = rule.label;

  // Source-specific wording preserving BR-AVL-02, BR-IDEM-02, DEC-014/015 distinctions
  switch (envelope.event) {
    case 'EVT-COM-09-01':
      return {
        title: 'Cảnh báo bảo mật / thay đổi định danh',
        body: `Phát sinh thay đổi bảo mật (${String((envelope.payload as any).change_kind)}) cho tham chiếu ${src.id}.`,
        linkPath: '/settings/notifications',
      };
    case 'EVT-COM-09-03':
      return {
        title: 'Không có tuyến vận chuyển khả dụng',
        body: `Đơn hàng ${String((envelope.payload as any).order_id)} (phiên bản ${String((envelope.payload as any).input_revision)}) hiện không có hãng vận chuyển khả dụng.`,
        linkPath: `/orders/${encodeURIComponent(src.id)}`,
      };
    case 'EVT-COM-09-04':
      return {
        title: 'API hãng vận chuyển gián đoạn / quá thời gian chờ',
        body: `Hãng vận chuyển gặp sự cố ${String((envelope.payload as any).failure_kind)} (sự cố ${String((envelope.payload as any).incident_id)}).`,
        linkPath: '/settings/carriers',
      };
    case 'EVT-COM-09-05':
      return {
        title: 'Không xác định kết quả tạo vận đơn — cần đối chiếu',
        body: `Vận đơn ${String((envelope.payload as any).shipment_id)} ở trạng thái CREATE_OUTCOME_UNKNOWN. Cần đối chiếu trạng thái hãng trước khi thao tác lại.`,
        linkPath: `/shipments/${encodeURIComponent(src.id)}`,
      };
    case 'EVT-COM-09-12':
      return {
        title: 'Chênh lệch đối soát ngân hàng',
        body: `Lô đối soát ${String((envelope.payload as any).batch_id)} chênh lệch ${String((envelope.payload as any).difference_vnd)} VND (mức bằng chứng: ${String((envelope.payload as any).evidence_level)}).`,
        linkPath: `/reconciliation/${encodeURIComponent(src.id)}`,
      };
    case 'EVT-COM-09-14':
      return {
        title: 'Khiếu nại đã được hãng chấp nhận — chưa nhận tiền ngân hàng',
        body: `Khiếu nại ${String((envelope.payload as any).claim_id)} đã được hãng chấp nhận ${String((envelope.payload as any).accepted_amount_vnd)} VND nhưng chưa có chứng từ thu tiền ngân hàng.`,
        linkPath: `/claims/${encodeURIComponent(src.id)}`,
      };
    default:
      return {
        title,
        body: `Sự kiện ${envelope.event} cho ${src.type} ${src.id}.`,
        linkPath: '/settings/notifications',
      };
  }
}
