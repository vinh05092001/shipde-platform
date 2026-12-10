import React from 'react';
import type { OrderRequestError } from './api';
import type { FieldErrors } from './form-model';

/** Paths the form renders next to an input; anything else is listed in the summary. */
const BOUND =
  /^(?:source_order_code|warehouse_id|recipient\.(?:name|phone)|address\.(?:line1|ward|district|province|canonical)|items|items\[\d+\]\.(?:name|sku|quantity)|parcels\[0\](?:\.(?:weight_gram|length_cm|width_cm|height_cm|declared_value_vnd))?|expected_cod_vnd|fee_payer|prohibited_goods_acknowledged|note)$/;

function headline(failure: OrderRequestError | null, count: number): string {
  if (!failure) return `Kiểm tra ${count} trường được đánh dấu. Đơn chưa được gửi.`;
  if (failure.status === 0)
    return 'Chưa nhận được phản hồi nên chưa rõ đơn đã lưu hay chưa. Bấm Lưu đơn lần nữa: cùng nội dung dùng lại cùng khóa nên không tạo đơn trùng.';
  if (failure.status === 401)
    return 'Phiên đăng nhập đã hết hạn. Đăng nhập lại ở tab mới, rồi quay lại tab này bấm Lưu đơn. Nội dung đơn vẫn được giữ ở đây.';
  if (failure.code === 'SCOPE_FORBIDDEN')
    return 'Kho gửi nằm ngoài phạm vi của bạn. Chọn kho khác. Đơn chưa được lưu.';
  if (failure.status === 403)
    return 'Bạn cần quyền tạo đơn hàng. Liên hệ chủ shop. Đơn chưa được lưu.';
  if (failure.code === 'DUPLICATE_ORDER_CODE')
    return 'Mã đơn nguồn đã được dùng. Đơn chưa được lưu.';
  if (failure.code === 'IDEMPOTENCY_CONFLICT')
    return 'Khóa gửi trước đã thuộc về đơn khác. Bấm Lưu đơn để gửi lại với khóa mới.';
  if (failure.status >= 500)
    return 'Hệ thống đang gặp sự cố nên chưa rõ đơn đã lưu hay chưa. Bấm Lưu đơn để thử lại với cùng khóa.';
  if (count > 0)
    return `Có ${count} trường chưa hợp lệ. Sửa các trường được đánh dấu; thông tin đã nhập được giữ nguyên.`;
  return 'Đơn chưa được lưu. Kiểm tra lại thông tin rồi thử lại.';
}

/** Server lookup id when a response carried one; otherwise the browser's id for the request. */
export function LookupId({ failure }: { failure: OrderRequestError }) {
  const id = failure.correlationId ?? failure.requestId;
  if (!id) return null;
  return (
    <p className="text-xs">
      {failure.correlationId ? 'Mã tra cứu' : 'Mã yêu cầu'}: <span className="font-mono">{id}</span>
    </p>
  );
}

export function SubmitFeedback({
  failure,
  errors,
}: {
  failure: OrderRequestError | null;
  errors: FieldErrors;
}) {
  const keys = Object.keys(errors);
  if (!failure && keys.length === 0) return null;
  const unbound = keys.filter((key) => !BOUND.test(key));
  return (
    <div
      role="alert"
      data-testid="order-submit-feedback"
      className="flex flex-col gap-1 rounded-md border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
    >
      <p>{headline(failure, keys.length)}</p>
      {unbound.length > 0 && (
        <ul className="list-disc pl-5">
          {unbound.map((key) => (
            <li key={key}>
              Thông tin bổ sung: {errors[key]}
            </li>
          ))}
        </ul>
      )}
      {failure?.status === 401 && (
        // A new tab keeps this tab's draft; the next save reads the new session token.
        <a href="/" target="_blank" rel="noopener noreferrer" className="underline self-start">
          Mở trang đăng nhập ở tab mới
        </a>
      )}
      {failure && (failure.correlationId || failure.requestId) && (
        <details key={failure.correlationId ?? failure.requestId} className="text-(--text-muted)">
          <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
          <LookupId failure={failure} />
        </details>
      )}
    </div>
  );
}
