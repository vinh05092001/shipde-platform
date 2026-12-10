'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ReturnScanReceipt } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, Lock, ScanBarcode } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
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
  dateStyle: 'short',
  timeStyle: 'medium',
});

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeFmt.format(date);
}

interface ScanFeedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
  existingReceiptId: string | null;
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
      setReceipts((prev) => [
        res.receipt,
        ...prev.filter((existing) => existing.id !== res.receipt.id),
      ]);
      setFeedback({
        tone: 'success',
        message: `Đã ghi nhận phiếu hoàn cho mã vận đơn ${res.receipt.waybill} (${res.receipt.carrier_code}).`,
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
      const warnKinds: ReturnScanFailureKind[] = [
        'forbidden',
        'not-found',
        'already-received',
        'not-expected',
        'conflict',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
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
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href="/returns/expected" className="btn-secondary">
          Xem hoàn chờ nhập
        </Link>
      </div>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`scan-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="flex items-start gap-2.5">
            {feedback.tone === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
              />
            ) : feedback.tone === 'warn' ? (
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)"
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedback.message}</p>
              <CorrelationId value={feedback.correlationId} />
            </div>
          </div>

          {feedback.existingReceiptId && (
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/returns/scans/${encodeURIComponent(feedback.existingReceiptId)}/condition`}
                className="btn-secondary shrink-0"
              >
                Kiểm tra tình trạng
              </Link>
              <Link
                href={`/returns/${encodeURIComponent(feedback.existingReceiptId)}/custody`}
                className="btn-secondary shrink-0"
              >
                Chuỗi lưu giữ
              </Link>
            </div>
          )}
        </section>
      )}

      <form
        onSubmit={handleScan}
        aria-labelledby="return-scan-heading"
        className="modern-card space-y-4 p-4 sm:p-5"
      >
        <h2
          id="return-scan-heading"
          title="Kiểm tra quyền kho, chặn quét trùng, đóng dấu giờ máy chủ."
          className="flex items-center gap-2 font-semibold"
        >
          <ScanBarcode aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
          Quét vận đơn
        </h2>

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
              placeholder="Ví dụ: GHN001234"
              onChange={(event) => {
                setWaybillRaw(event.target.value);
                keyRef.current = clientRequestId();
                scannedAtRef.current = new Date().toISOString();
              }}
              className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm uppercase focus:border-(--border-focus) focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="btn-primary shrink-0"
            disabled={!canSubmit}
            aria-busy={submitting}
          >
            {submitting ? 'Đang ghi nhận…' : 'Xác nhận nhập hoàn'}
          </button>
        </div>
      </form>

      <section aria-labelledby="recent-scans-heading" className="modern-card space-y-3 p-4 sm:p-5">
        <h2 id="recent-scans-heading" className="font-semibold">
          Phiếu đã quét trong phiên ({receipts.length})
        </h2>
        {receipts.length === 0 ? (
          <p className="text-sm text-(--text-secondary)">Chưa quét kiện nào.</p>
        ) : (
          <div className="min-w-0 sm:overflow-x-auto">
            <table
              role="table"
              aria-labelledby="recent-scans-heading"
              className="block w-full text-sm sm:table"
            >
              <thead
                role="rowgroup"
                className="sr-only text-(--text-secondary) sm:not-sr-only sm:table-header-group"
              >
                <tr role="row">
                  <th role="columnheader" scope="col" className="pb-2 pr-3 text-left">
                    Mã vận đơn
                  </th>
                  <th role="columnheader" scope="col" className="pb-2 px-2 text-left">
                    Hãng
                  </th>
                  <th role="columnheader" scope="col" className="pb-2 px-2 text-left">
                    Giờ nhận
                  </th>
                  <th role="columnheader" scope="col" className="pb-2 pl-2 text-right">
                    Bước tiếp theo
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="block sm:table-row-group">
                {receipts.map((receipt) => (
                  <tr
                    role="row"
                    key={receipt.id}
                    className="grid min-w-0 grid-cols-2 gap-2 border-t border-(--border-subtle) py-3 sm:table-row"
                  >
                    <th
                      role="rowheader"
                      scope="row"
                      className="col-span-2 min-w-0 text-left font-mono font-semibold sm:py-2.5 sm:pr-3"
                    >
                      <span className="block truncate" title={receipt.waybill}>
                        {receipt.waybill}
                      </span>
                    </th>
                    <td role="cell" className="min-w-0 font-semibold sm:px-2 sm:py-2.5">
                      <span className="block truncate" title={receipt.carrier_code}>
                        {receipt.carrier_code}
                      </span>
                    </td>
                    <td
                      role="cell"
                      className="min-w-0 text-right tabular-nums text-(--text-secondary) sm:px-2 sm:py-2.5 sm:text-left"
                    >
                      {formatTime(receipt.received_at)}
                    </td>
                    <td role="cell" className="col-span-2 min-w-0 sm:py-2.5 sm:pl-2 sm:text-right">
                      <div className="flex flex-wrap gap-3 text-xs font-semibold sm:inline-flex">
                        <Link
                          href={`/returns/scans/${encodeURIComponent(receipt.id)}/condition`}
                          className="underline"
                        >
                          Kiểm tra tình trạng
                        </Link>
                        <Link
                          href={`/returns/${encodeURIComponent(receipt.id)}/custody`}
                          className="underline"
                        >
                          Chuỗi lưu giữ
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
