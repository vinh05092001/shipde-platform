'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, FileX, Printer, RefreshCw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { LabelError, NoLabelReason } from './label-api';
import type { PaperSize } from './label-print-api';
import { LabelSessionFrame, lock, Panel } from './LabelPanel';
import { pageCss, PaperSelect, PrintedLine, PrintFailure } from './LabelPrintParts';
import { LabelSheet } from './LabelSheet';
import { useLabelPrint } from './useLabelPrint';
import { type OnSessionInvalid, useShipmentLabel } from './useShipmentLabel';

/** D9.5: only the label sheet prints, on 100 mm × 150 mm (4×6 inch thermal) paper. */
const PRINT_CSS = `@media print {
  @page { size: 100mm 150mm; margin: 0; }
  body * { visibility: hidden !important; }
  [data-print-label], [data-print-label] * { visibility: visible !important; }
  [data-print-label] { position: fixed; inset: 0; max-width: none; border: 0; }
}`;

export const NO_LABEL_TEXT: Record<NoLabelReason, string> = {
  NOT_CREATED: 'Vận đơn chưa được tạo với hãng vận chuyển nên chưa có nhãn.',
  CANCELLED: 'Vận đơn đã huỷ. Nhãn cũ không còn dùng được, không dán lên kiện hàng.',
  CARRIER_SWITCHED:
    'Vận đơn đã chuyển sang hãng khác. Nhãn cũ không còn dùng được, không dán lên kiện hàng.',
  MISSING_SENDER: 'Vận đơn chưa gắn kho lấy hàng nên nhãn không có người gửi.',
  UNKNOWN: 'Vận đơn này hiện không có nhãn để in.',
};

const FAILURE_TEXT: Record<
  Exclude<LabelError['kind'], 'session' | 'no_label'>,
  [string, string]
> = {
  session_changed: [
    'Phiên đăng nhập đã thay đổi ở tab khác',
    'Nhãn của phiên trước đã được ẩn. Tải lại trang để xem bằng phiên hiện tại.',
  ],
  forbidden: [
    'Bạn không có quyền in nhãn vận đơn (403)',
    'Cần quyền in nhãn và bàn giao (shipment:print_handover). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn',
    'Vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem.',
  ],
  unavailable: [
    'Không tải được nhãn vận đơn',
    'Máy chủ chưa trả lời được hoặc trả về dữ liệu không hợp lệ. Chưa có gì được in.',
  ],
};

function Failure({ error, onRetry }: { error: LabelError; onRetry: () => void }) {
  if (error.kind === 'session') return null;
  if (error.kind === 'no_label')
    return (
      <Panel
        testId="label-none"
        icon={<FileX aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />}
        title="Không có nhãn để in"
        detail={NO_LABEL_TEXT[error.reason]}
        correlationId={error.correlationId}
      />
    );
  const [title, detail] = FAILURE_TEXT[error.kind];
  const retry = error.kind === 'unavailable';
  return (
    <Panel
      testId={`label-${error.kind}`}
      icon={
        retry ? (
          <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />
        ) : (
          lock
        )
      }
      title={title}
      detail={detail}
      correlationId={error.correlationId}
    >
      {error.kind === 'session_changed' ? (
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

function LabelBody({
  token,
  shipmentId,
  onSessionInvalid,
}: {
  token: string;
  shipmentId: string;
  onSessionInvalid: OnSessionInvalid;
}) {
  const { pending, read, error, reload } = useShipmentLabel(token, shipmentId, onSessionInvalid);
  const printing = useLabelPrint(token, onSessionInvalid);
  const [paper, setPaper] = useState<PaperSize | null>(null);
  const printed = printing.read?.items[0] ?? null;
  // FEAT-LBL-02 D7.4: the dialog opens only once the print is recorded and decoded.
  useEffect(() => {
    if (printing.read) window.print();
  }, [printing.read]);
  if (error) return <Failure error={error} onRetry={reload} />;
  if (!read)
    return (
      <div role="status" data-testid="label-loading" className="modern-card space-y-3 p-5">
        <span className="sr-only">Đang tải nhãn vận đơn…</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-12 animate-pulse rounded-lg bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  const busy = pending || printing.pending;
  const record = () => printing.print([shipmentId], paper);
  const refresh = () => {
    printing.reset();
    reload();
  };
  return (
    <section aria-label="Nhãn sẵn sàng in" className="modern-card space-y-4 p-5">
      {printed && <style>{pageCss(printed.paper_size)}</style>}
      <div className="flex flex-wrap items-center gap-2">
        <PaperSelect value={paper} onChange={setPaper} disabled={busy} />
        <button
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={record}
          data-testid="label-print"
        >
          <Printer aria-hidden="true" className="h-4 w-4" />
          {printing.pending ? 'Đang ghi nhận lượt in…' : 'In nhãn'}
        </button>
        {printed && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => window.print()}
            data-testid="label-print-again"
          >
            Mở lại hộp thoại in
          </button>
        )}
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={refresh}
          data-testid="label-reload"
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {pending ? 'Đang tải lại…' : 'Tải lại'}
        </button>
      </div>
      <p className="text-xs text-(--text-secondary)">
        Mỗi lần bấm “In nhãn” được Ship Dễ ghi nhận một lượt in (từ lần thứ hai là in lại), rồi mới
        mở hộp thoại in của trình duyệt. Chọn đúng máy in của kho trong hộp thoại.
      </p>
      {printed && <PrintedLine item={printed} />}
      {printing.error && (
        <PrintFailure
          error={printing.error}
          which={() => 'Vận đơn này'}
          noLabelText={NO_LABEL_TEXT}
          onRetry={record}
        />
      )}
      <LabelSheet label={printed?.label ?? read.label} />
      <CorrelationId value={printing.read?.correlationId ?? read.correlationId} />
    </section>
  );
}

/** SCR-LABEL-01 "In nhãn" for one shipment (FEAT-LBL-01 D9); printing is recorded (FEAT-LBL-02 D7). */
export function ShipmentLabelScreen({ shipmentId }: { shipmentId: string }) {
  return (
    <LabelSessionFrame
      testPrefix="label"
      title="In nhãn vận đơn"
      intro="Nhãn do Ship Dễ dựng từ dữ liệu vận đơn đã lưu: hãng, mã vận đơn, người gửi, người nhận và tiền thu hộ."
      head={<style>{PRINT_CSS}</style>}
      body={(token, onSessionInvalid) => (
        <LabelBody
          key={`${token}:${shipmentId}`}
          token={token}
          shipmentId={shipmentId}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    />
  );
}
