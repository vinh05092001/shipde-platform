'use client';

import React from 'react';
import type { ShipmentLabelPrintItem } from '@shipde/contracts';
import { AlertTriangle, FileX } from 'lucide-react';
import type { NoLabelReason } from './label-api';
import { PAPER_SIZES, type PaperSize, type PrintError } from './label-print-api';
import { lock, Panel } from './LabelPanel';

/** D7.3: the printed page per paper size; K80 is one label per cut on an 80 mm roll. */
export const PAPER_MM: Record<PaperSize, [number, number]> = {
  A6: [105, 148],
  A5: [148, 210],
  A4: [210, 297],
  K80: [80, 150],
};

/** `@page` rules: unnamed for one size, or one named page per size for a mixed batch. */
export function pageCss(size: PaperSize | null) {
  if (size) return `@media print { @page { size: ${PAPER_MM[size].join('mm ')}mm; margin: 0; } }`;
  const named = PAPER_SIZES.map(
    (s) => `@page paper-${s} { size: ${PAPER_MM[s].join('mm ')}mm; margin: 0; }`
  );
  return `@media print { ${named.join(' ')} }`;
}

const SOURCE_TEXT: Record<ShipmentLabelPrintItem['paper_size_source'], string> = {
  REQUEST: 'theo lựa chọn khi in',
  WAREHOUSE: 'mặc định của kho',
  DEFAULT: 'A6 mặc định (kho chưa đặt khổ hợp lệ)',
};

export function PaperSelect({
  value,
  onChange,
  disabled,
}: {
  value: PaperSize | null;
  onChange: (value: PaperSize | null) => void;
  disabled: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      Khổ giấy
      <select
        data-testid="label-paper"
        className="input-field w-auto"
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) => onChange((event.target.value || null) as PaperSize | null)}
      >
        <option value="">Mặc định của kho</option>
        {PAPER_SIZES.map((size) => (
          <option key={size} value={size}>
            {size}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One recorded print: its number, reprint badge, paper and the printer to pick in the dialog. */
export function PrintedLine({ item }: { item: ShipmentLabelPrintItem }) {
  return (
    <p data-testid="label-printed" className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-mono">{item.label.tracking_code}</span>
      <span data-testid="label-print-number" className="font-semibold">
        Lần in {item.print_number}
      </span>
      {item.reprint && (
        <span data-testid="label-reprint" className="status-pill status-warn">
          In lại
        </span>
      )}
      <span className="text-(--text-secondary)">
        Khổ {item.paper_size} ({SOURCE_TEXT[item.paper_size_source]}) · {item.dpi} dpi
        {item.printer_name ? ` · Máy in của kho: ${item.printer_name}` : ' · Kho chưa đặt máy in'}
      </span>
    </p>
  );
}

const FAILURE_TEXT: Record<
  Exclude<PrintError['kind'], 'session' | 'not_found' | 'no_label' | 'conflict'>,
  [string, string]
> = {
  session_changed: [
    'Phiên đăng nhập đã thay đổi ở tab khác',
    'Kết quả in của phiên trước đã được ẩn. Tải lại trang để in bằng phiên hiện tại.',
  ],
  forbidden: [
    'Bạn không có quyền in nhãn vận đơn (403)',
    'Cần quyền in nhãn và bàn giao (shipment:print_handover). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  in_progress: [
    'Nhãn đang được in ở yêu cầu khác',
    'Một lượt in khác của cùng vận đơn đang được ghi nhận. Chưa có gì được in; hãy thử lại.',
  ],
  invalid: [
    'Danh sách vận đơn không hợp lệ',
    'Máy chủ từ chối danh sách đã chọn. Chưa có gì được in.',
  ],
  unavailable: [
    'Không ghi nhận được lượt in',
    'Máy chủ chưa trả lời được hoặc trả về dữ liệu không hợp lệ. Chưa có gì được in; lượt in có thể đã được ghi nhận, in lại sẽ được đánh số là in lại.',
  ],
};

const warn = <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />;

/** D7.5: every refusal prints nothing; `which` names the shipment at a refused position. */
export function PrintFailure({
  error,
  which,
  noLabelText,
  onRetry,
}: {
  error: PrintError;
  which: (index: number | undefined) => string;
  /** The label screen's reason table (FEAT-LBL-01 D9.3), so both screens word a reason alike. */
  noLabelText: Record<NoLabelReason, string>;
  onRetry: () => void;
}) {
  const { kind, correlationId, detail } = error;
  if (kind === 'session') return null;
  if (kind === 'not_found' || kind === 'no_label' || kind === 'conflict') {
    const text =
      kind === 'not_found'
        ? `${which(detail.index)} không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem.`
        : kind === 'no_label'
          ? `${which(detail.index)}: ${noLabelText[detail.reason ?? 'UNKNOWN']}`
          : `Máy chủ từ chối lượt in (mã ${detail.code ?? 'không rõ'}).`;
    return (
      <Panel
        testId={`label-print-${kind}`}
        icon={<FileX aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />}
        title="Không in được nhãn"
        detail={`${text} Chưa có nhãn nào được in hay ghi nhận.`}
        correlationId={correlationId}
      />
    );
  }
  const [title, detailText] = FAILURE_TEXT[kind];
  const retry = kind === 'in_progress' || kind === 'unavailable';
  return (
    <Panel
      testId={`label-print-${kind}`}
      icon={retry ? warn : lock}
      title={title}
      detail={detailText}
      correlationId={correlationId}
    >
      {kind === 'session_changed' ? (
        <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
          Tải lại trang
        </button>
      ) : retry ? (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      ) : null}
    </Panel>
  );
}
