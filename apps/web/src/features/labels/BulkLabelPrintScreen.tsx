'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { FileX, Printer } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { ShellTargets } from '@/components/shell/AppShell';
import { MAX_PRINT_IDS, type PaperSize, parseShipmentIds } from './label-print-api';
import { LabelSessionFrame, Panel } from './LabelPanel';
import { pageCss, PaperSelect, PrintedLine, PrintFailure } from './LabelPrintParts';
import { LabelSheet } from './LabelSheet';
import { NO_LABEL_TEXT } from './ShipmentLabelScreen';
import { useLabelPrint } from './useLabelPrint';
import type { OnSessionInvalid } from './useShipmentLabel';

/**
 * D7.3: only the batch prints. It is portalled to <body>, every other child of <body> is hidden in
 * print, and each label sits on its own named page of its recorded paper size.
 */
const BATCH_CSS = `@media screen { [data-print-batch] { display: none; } }
@media print {
  body > *:not([data-print-batch]) { display: none !important; }
  [data-print-page] { break-after: page; }
  [data-print-page]:last-child { break-after: auto; }
  [data-print-page] [data-print-label] { max-width: none; border: 0; }
}`;

function BulkBody({
  token,
  ids,
  onSessionInvalid,
}: {
  token: string;
  ids: string[];
  onSessionInvalid: OnSessionInvalid;
}) {
  const printing = useLabelPrint(token, onSessionInvalid);
  const [paper, setPaper] = useState<PaperSize | null>(null);
  const { read, error, pending } = printing;
  // D7.4: the dialog opens only once the batch is recorded, decoded and rendered.
  useEffect(() => {
    if (read) window.print();
  }, [read]);
  const record = () => printing.print(ids, paper);
  const which = (index: number | undefined) =>
    index === undefined ? 'Một vận đơn đã chọn' : `Vận đơn thứ ${index + 1} (${ids[index]})`;
  return (
    <section aria-label="In nhãn hàng loạt" className="modern-card space-y-4 p-5">
      <p data-testid="label-bulk-count" className="font-semibold">
        Đã chọn {ids.length} vận đơn
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <PaperSelect value={paper} onChange={setPaper} disabled={pending} />
        <button
          type="button"
          className="btn-primary"
          disabled={pending}
          onClick={record}
          data-testid="label-print"
        >
          <Printer aria-hidden="true" className="h-4 w-4" />
          {pending ? 'Đang ghi nhận lượt in…' : `In ${ids.length} nhãn`}
        </button>
        {read && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => window.print()}
            data-testid="label-print-again"
          >
            Mở lại hộp thoại in
          </button>
        )}
      </div>
      <p className="text-xs text-(--text-secondary)">
        Mỗi lần bấm “In” được Ship Dễ ghi nhận một lượt in cho từng vận đơn (từ lần thứ hai là in
        lại), rồi mới mở hộp thoại in. Nếu một vận đơn không in được thì không vận đơn nào được in.
      </p>
      {error && (
        <PrintFailure error={error} which={which} noLabelText={NO_LABEL_TEXT} onRetry={record} />
      )}
      {read && (
        <>
          <ol data-testid="label-bulk-result" className="space-y-1">
            {read.items.map((item) => (
              <li key={item.shipment_id}>
                <PrintedLine item={item} />
              </li>
            ))}
          </ol>
          <CorrelationId value={read.correlationId} />
          {createPortal(
            <div data-print-batch="" data-testid="label-batch">
              <style>{pageCss(null)}</style>
              {read.items.map((item) => (
                <div
                  key={item.shipment_id}
                  data-print-page=""
                  style={{ page: `paper-${item.paper_size}` }}
                >
                  <LabelSheet label={item.label} />
                </div>
              ))}
            </div>,
            document.body
          )}
        </>
      )}
    </section>
  );
}

function EmptySelection() {
  const shipments = React.useContext(ShellTargets).find((target) => target.id === 'shipments');
  return (
    <section aria-labelledby="label-empty-title" className="modern-card space-y-3 p-5">
      <h2 id="label-empty-title" className="font-semibold">
        Chưa chọn vận đơn
      </h2>
      {shipments ? (
        <>
          <p className="text-sm text-(--text-secondary)">
            Tìm vận đơn cần in theo mã vận đơn hoặc mã đơn hàng trong danh sách. Nếu đã có liên kết
            in nhãn cho các vận đơn đó, hãy mở liên kết để chọn khổ giấy và in.
          </p>
          <Link href={shipments.href} className="btn-primary">
            Mở danh sách vận đơn
          </Link>
        </>
      ) : (
        <p className="text-sm text-(--text-secondary)">
          Nhờ người phụ trách vận đơn gửi liên kết in nhãn cho các vận đơn cần in. Mở liên kết để
          chọn khổ giấy và in.
        </p>
      )}
    </section>
  );
}

/** SCR-LABEL-01 bulk print (FEAT-LBL-02 Slice B, D7) for the shipments in `?ids=`. */
export function BulkLabelPrintScreen({ rawIds }: { rawIds: string }) {
  const ids = parseShipmentIds(rawIds);
  return (
    <LabelSessionFrame
      testPrefix="label"
      title="In nhãn hàng loạt"
      intro="In nhãn Ship Dễ cho các vận đơn đã chọn trong một lượt: mỗi nhãn được đánh số lần in và ghi nhận."
      head={<style>{BATCH_CSS}</style>}
      body={(token, onSessionInvalid) =>
        ids ? (
          <BulkBody
            key={`${token}:${ids.join(',')}`}
            token={token}
            ids={ids}
            onSessionInvalid={onSessionInvalid}
          />
        ) : rawIds.trim() === '' ? (
          <EmptySelection />
        ) : (
          <Panel
            testId="label-bulk-invalid"
            icon={<FileX aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />}
            title="Danh sách vận đơn không hợp lệ"
            detail={`Cần từ 1 đến ${MAX_PRINT_IDS} mã vận đơn hợp lệ, phân tách bằng dấu phẩy. Chưa có gì được gửi hay in.`}
            correlationId={null}
          />
        )
      }
    />
  );
}
