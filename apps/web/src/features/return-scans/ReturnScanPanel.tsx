'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ReturnScanReceipt } from '@shipde/contracts';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Ellipsis,
  History,
  PackageCheck,
  ScanBarcode,
  Truck,
} from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { Sheet } from '@/components/ui/sheet';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { CARRIER_LABEL } from '@/features/carriers/fallback/labels';
import { clientRequestId } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  normalizeWaybillInput,
  ReturnScanError,
  submitReturnScan,
  type ReturnScanFailureKind,
} from './return-scan-api';

const dateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
});

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeFmt.format(date);
}

interface ScanFeedback {
  tone: 'success' | 'warn' | 'error';
  failure?: ReturnScanFailureKind;
  message: string;
  correlationId: string | null;
  existingReceiptId: string | null;
}

function ReceiptCarrier({ code }: { code: string }) {
  const label = Object.hasOwn(CARRIER_LABEL, code) ? CARRIER_LABEL[code] : 'Hãng vận chuyển';
  return (
    <span
      className="inline-flex max-w-full items-center gap-2 rounded-lg bg-(--bg-subtle) px-2 py-1"
      title={label + ' · ' + code}
    >
      <Truck size={16} aria-hidden="true" className="shrink-0 text-(--text-secondary)" />
      <span className="min-w-0">
        <span className="block truncate text-sm">{label}</span>
        <code className="block truncate font-mono text-xs text-(--text-secondary)">{code}</code>
      </span>
    </span>
  );
}

function ReceiptLinks({ id }: { id: string }) {
  const receiptId = encodeURIComponent(id);
  return (
    <div className="flex flex-wrap gap-2">
      <Link href={`/returns/scans/${receiptId}/condition`} className="btn-secondary">
        <ClipboardCheck aria-hidden="true" size={16} /> Kiểm tra tình trạng
      </Link>
      <Link href={`/returns/${receiptId}/custody`} className="btn-secondary">
        <History aria-hidden="true" size={16} /> Chuỗi lưu giữ
      </Link>
    </div>
  );
}

export function ReturnScanPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [waybillRaw, setWaybillRaw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [receipts, setReceipts] = useState<ReturnScanReceipt[]>([]);
  const [failedAttempts, setFailedAttempts] = useState<
    { attempt: number; waybill: string; message: string }[]
  >([]);
  const [showFailures, setShowFailures] = useState(false);
  const [selectedReceipt, setSelectedReceipt] = useState<ReturnScanReceipt | null>(null);

  const keyRef = useRef<string>(clientRequestId());
  const scannedAtRef = useRef<string | null>(null);
  const submittingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  // Handheld scanners type into the focused field: focus on load and after every scan.
  useEffect(() => {
    if (!submitting) inputRef.current?.focus();
  }, [submitting]);

  const normalized = normalizeWaybillInput(waybillRaw);
  const canSubmit = !submitting && normalized !== null;

  async function handleScan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !normalized) return;

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const scannedAt = scannedAtRef.current ?? new Date().toISOString();
      scannedAtRef.current = scannedAt;
      const res = await submitReturnScan(
        token,
        { waybill: normalized, device_scanned_at: scannedAt },
        keyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      keyRef.current = clientRequestId();
      scannedAtRef.current = null;
      setWaybillRaw('');
      setShowFailures(false);
      setReceipts((prev) => [
        res.receipt,
        ...prev.filter((existing) => existing.id !== res.receipt.id),
      ]);
      setFeedback({
        tone: 'success',
        message: `Đã ghi nhận phiếu hoàn cho mã vận đơn ${res.receipt.waybill}.`,
        correlationId: res.correlationId,
        existingReceiptId: res.receipt.id,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ReturnScanError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ReturnScanError ? caught : new ReturnScanError('unavailable', null);
      setFailedAttempts((previous) => [
        { attempt: previous.length + 1, waybill: normalized, message: err.message },
        ...previous,
      ]);
      const warnKinds: ReturnScanFailureKind[] = [
        'forbidden',
        'not-found',
        'already-received',
        'not-expected',
        'conflict',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        failure: err.kind,
        message: err.message,
        correlationId: err.correlationId,
        existingReceiptId: err.existingReceiptId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <SectionCard
        title="Quét vận đơn"
        description="Dùng máy quét hoặc nhập mã rồi nhấn Enter."
        icon={ScanBarcode}
      >
        <form id="return-scan-form" onSubmit={handleScan} aria-label="Quét vận đơn">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1 space-y-1.5">
              <label htmlFor="return-scan-waybill" className="block text-sm font-semibold">
                Mã vận đơn hoàn
              </label>
              <input
                ref={inputRef}
                id="return-scan-waybill"
                type="text"
                value={waybillRaw}
                disabled={submitting}
                autoComplete="off"
                placeholder="Quét hoặc nhập mã vận đơn"
                onChange={(event) => {
                  setWaybillRaw(event.target.value);
                  if (feedback?.failure === 'unavailable') setFeedback(null);
                  keyRef.current = clientRequestId();
                  scannedAtRef.current = new Date().toISOString();
                }}
                className="modern-input h-14 w-full px-4 font-mono text-lg uppercase placeholder:normal-case"
              />
            </div>
            <button
              type="submit"
              className="btn-primary min-h-14 shrink-0"
              disabled={!canSubmit}
              aria-busy={submitting}
            >
              <ScanBarcode aria-hidden="true" size={18} />
              {submitting ? 'Đang ghi nhận…' : 'Xác nhận nhập hoàn'}
            </button>
          </div>
        </form>
      </SectionCard>
      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`scan-feedback-${feedback.tone}`}
          className={`rounded-xl border text-sm ${
            {
              success: 'border-(--status-ok-border) bg-(--status-ok-bg)',
              warn: 'border-(--status-warn-border) bg-(--status-warn-bg)',
              error: 'border-(--status-risk-border) bg-(--status-risk-bg)',
            }[feedback.tone]
          }`}
        >
          {feedback.existingReceiptId ? (
            <div className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="flex min-w-0 max-w-full items-start gap-2">
                {feedback.tone === 'success' ? (
                  <CheckCircle2
                    aria-hidden="true"
                    className="size-5 shrink-0 text-(--status-ok-text)"
                  />
                ) : (
                  <AlertTriangle
                    aria-hidden="true"
                    className="size-5 shrink-0 text-(--status-warn-text)"
                  />
                )}
                <div className="min-w-0">
                  <p title={feedback.message} className="line-clamp-2 wrap-anywhere font-semibold">
                    {feedback.message}
                  </p>
                  <CorrelationId value={feedback.correlationId} />
                </div>
              </div>
              <ReceiptLinks id={feedback.existingReceiptId} />
            </div>
          ) : (
            <EmptyState
              variant="plain"
              icon={AlertTriangle}
              title={
                feedback.failure === 'forbidden'
                  ? 'Chưa có quyền nhận kiện này'
                  : 'Chưa thể ghi nhận kiện hoàn'
              }
              description={feedback.message}
              action={
                feedback.failure === 'unavailable' ? (
                  <button
                    type="submit"
                    form="return-scan-form"
                    className="btn-secondary"
                    disabled={!canSubmit}
                  >
                    Gửi lại lượt quét
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => inputRef.current?.select()}
                  >
                    Kiểm tra mã vận đơn
                  </button>
                )
              }
            >
              <CorrelationId value={feedback.correlationId} />
            </EmptyState>
          )}
        </section>
      )}

      <div
        role="group"
        aria-label="Kết quả quét trong phiên"
        className="grid grid-cols-2 gap-3 *:before:inset-y-0! *:before:right-auto! *:before:h-auto! *:before:w-1!"
      >
        <StatCard
          label="Phiếu đã nhận"
          value={receipts.length}
          icon={PackageCheck}
          tone={receipts.length ? 'ok' : 'neutral'}
          pressed={!showFailures}
          onClick={() => setShowFailures(false)}
        />
        <StatCard
          label="Lượt quét lỗi"
          value={failedAttempts.length}
          icon={AlertTriangle}
          tone={failedAttempts.length ? 'risk' : 'neutral'}
          pressed={showFailures}
          onClick={() => setShowFailures(true)}
        />
      </div>
      {showFailures ? (
        <SectionCard
          title={`Lượt quét lỗi trong phiên (${failedAttempts.length})`}
          icon={AlertTriangle}
          description="Lượt quét gần nhất ở đầu danh sách."
          flush
        >
          {failedAttempts.length ? (
            <ul className="divide-y divide-(--border-subtle)">
              {failedAttempts.map(({ attempt, waybill, message }) => (
                <li key={attempt} className="px-4 py-3 text-sm">
                  <span title={waybill} className="block truncate font-mono font-semibold">
                    {waybill}
                  </span>
                  <span title={message} className="block truncate text-(--text-secondary)">
                    {message}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              variant="plain"
              icon={CheckCircle2}
              title="Chưa có lượt quét lỗi"
              description="Các lượt quét chưa tạo được phiếu sẽ xuất hiện ở đây."
              action={
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => inputRef.current?.focus()}
                >
                  Tiếp tục quét
                </button>
              }
            />
          )}
        </SectionCard>
      ) : (
        <SectionCard
          title={`Phiếu đã quét trong phiên (${receipts.length})`}
          icon={PackageCheck}
          description="Phiếu mới nhất ở đầu danh sách."
          flush
        >
          {receipts.length === 0 ? (
            <EmptyState
              variant="plain"
              icon={PackageCheck}
              title="Chưa quét kiện nào"
              description="Phiếu nhận sẽ xuất hiện ở đây khi kho ghi nhận kiện đầu tiên."
              action={
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => inputRef.current?.focus()}
                >
                  Nhập mã vận đơn
                </button>
              }
            />
          ) : (
            <table
              aria-label="Phiếu đã quét trong phiên"
              className="block w-full text-left text-sm sm:table sm:table-fixed"
            >
              <thead className="sr-only bg-(--bg-subtle) text-(--text-secondary) sm:not-sr-only sm:table-header-group">
                <tr>
                  {['Mã vận đơn', 'Hãng vận chuyển', 'Giờ nhận tại kho', 'Thao tác'].map(
                    (column) => (
                      <th
                        key={column}
                        scope="col"
                        className="px-4 py-2 font-medium last:w-24 last:text-right"
                      >
                        {column}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody className="block divide-y divide-(--border-subtle) sm:table-row-group">
                {receipts.map((receipt) => (
                  <tr
                    key={receipt.id}
                    className="grid grid-cols-2 items-center gap-2 p-4 sm:table-row"
                  >
                    <th scope="row" className="col-span-2 min-w-0 sm:px-4 sm:py-3">
                      <span
                        title={receipt.waybill}
                        className="block truncate font-mono font-semibold"
                      >
                        {receipt.waybill}
                      </span>
                    </th>
                    <td className="min-w-0 sm:px-4 sm:py-3">
                      <ReceiptCarrier code={receipt.carrier_code} />
                    </td>
                    <td className="row-start-3 col-span-2 text-(--text-secondary) sm:px-4 sm:py-3">
                      <span className="sm:hidden">Giờ nhận · </span>
                      <time
                        className="whitespace-nowrap tabular-nums"
                        dateTime={receipt.received_at}
                      >
                        {formatTime(receipt.received_at)}
                      </time>
                    </td>
                    <td className="col-start-2 row-start-2 text-right sm:px-4 sm:py-3">
                      <button
                        type="button"
                        className="btn-secondary min-h-10 min-w-10"
                        aria-label={`Thao tác với vận đơn ${receipt.waybill}`}
                        title="Mở thao tác với phiếu nhận"
                        aria-haspopup="dialog"
                        onClick={() => setSelectedReceipt(receipt)}
                      >
                        <Ellipsis aria-hidden="true" size={18} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>
      )}
      <Sheet
        open={selectedReceipt !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedReceipt(null);
        }}
        title="Thao tác với phiếu nhận"
      >
        {selectedReceipt && (
          <div className="space-y-3 p-4">
            <p className="truncate font-mono" title={selectedReceipt.waybill}>
              {selectedReceipt.waybill}
            </p>
            <ReceiptLinks id={selectedReceipt.id} />
          </div>
        )}
      </Sheet>
    </div>
  );
}
