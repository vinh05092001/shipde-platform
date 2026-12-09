'use client';

import { AlertTriangle, CheckCircle2, FileText, Lock, RefreshCw, Upload } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CarrierAccountPicker } from '@/features/carriers/accounts/CarrierAccountPicker';
import { clientRequestId, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  bytesToBase64,
  formatBytes,
  hasPdfSignature,
  listRateContractDocuments,
  MAX_PDF_BYTES,
  type RateContractDocument,
  RateContractError,
  type RateContractFailureKind,
  registerRateContractDocument,
} from './rate-contracts-api';

const PAGE_SIZE = 25;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | {
      kind: 'ready';
      items: RateContractDocument[];
      page: number;
      pageSize: number;
      correlationId: string | null;
    };

interface Feedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

export function RateContractDocumentsPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [title, setTitle] = useState('');
  const [version, setVersion] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('2026-12-01');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    size: number;
    base64: string;
  } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const keyRef = useRef<string>(clientRequestId());
  const submittingRef = useRef(false);
  const uploadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => uploadAbortRef.current?.abort(), []);

  const triggerReload = useCallback(() => {
    setState({ kind: 'loading' });
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const session = beginLedgerSession(token);
    const controller = new AbortController();

    listRateContractDocuments(token, { page, pageSize: PAGE_SIZE }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        setState({
          kind: 'ready',
          items: res.items,
          page: res.page,
          pageSize: res.pageSize,
          correlationId: res.correlationId,
        });
      })
      .catch((caught: unknown) => {
        if (!isCurrentSession(session)) return;
        if (
          caught instanceof RateContractError &&
          (caught.kind === 'session' || caught.kind === 'stale-session')
        ) {
          onSessionInvalid(session, caught.correlationId);
          return;
        }
        if (controller.signal.aborted) return;
        if (caught instanceof RateContractError && caught.kind === 'forbidden') {
          setState({ kind: 'forbidden', correlationId: caught.correlationId });
          return;
        }
        const err =
          caught instanceof RateContractError ? caught : new RateContractError('unavailable', null);
        setState({ kind: 'error', message: err.message, correlationId: err.correlationId });
      });

    return () => controller.abort();
  }, [token, page, reloadNonce, onSessionInvalid]);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    keyRef.current = clientRequestId();
    setFileError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (file.size === 0 || file.size > MAX_PDF_BYTES) {
      setSelectedFile(null);
      setFileError('Tệp PDF phải khác rỗng và không vượt quá 10 MB.');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasPdfSignature(bytes)) {
      setSelectedFile(null);
      setFileError('Tệp đã chọn không có chữ ký PDF hợp lệ (%PDF-).');
      return;
    }
    setSelectedFile({
      name: file.name,
      size: bytes.length,
      base64: bytesToBase64(bytes),
    });
  }

  const trimmedAccount = carrierAccountId.trim();
  const trimmedTitle = title.trim();
  const trimmedVersion = version.trim();
  const dateRangeValid =
    effectiveFrom !== '' && (effectiveTo === '' || effectiveTo >= effectiveFrom);
  const canSubmit =
    !submitting &&
    isUuid(trimmedAccount) &&
    trimmedTitle.length > 0 &&
    trimmedTitle.length <= 200 &&
    trimmedVersion.length > 0 &&
    trimmedVersion.length <= 32 &&
    dateRangeValid &&
    selectedFile !== null;

  async function handleRegister(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !canSubmit || !selectedFile) return;

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    try {
      const res = await registerRateContractDocument(
        token,
        {
          carrier_account_id: trimmedAccount,
          title: trimmedTitle,
          version: trimmedVersion,
          effective_from: effectiveFrom,
          effective_to: effectiveTo || null,
          file_name: selectedFile.name,
          content_base64: selectedFile.base64,
        },
        keyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      keyRef.current = clientRequestId();
      setTitle('');
      setVersion('');
      setSelectedFile(null);
      setFeedback({
        tone: 'success',
        message: res.replayed
          ? `Tài liệu hợp đồng phiên bản ${res.document.version} đã được đăng ký trước đó.`
          : `Đã đăng ký tài liệu hợp đồng nguồn ${res.document.title} (phiên bản ${res.document.version}).`,
        correlationId: res.correlationId,
      });
      triggerReload();
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof RateContractError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof RateContractError ? caught : new RateContractError('unavailable', null);
      const warnKinds: RateContractFailureKind[] = [
        'forbidden',
        'not-found',
        'version-exists',
        'idempotency-conflict',
        'payload-too-large',
        'validation',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href="/reconciliation/rates" className="text-(--text-secondary) underline">
          Về tổng quan bảng giá & hợp đồng
        </Link>
        <Link href="/reconciliation/rates/versions" className="text-(--text-secondary) underline">
          Phiên bản quy tắc cước
        </Link>
      </div>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`rate-contract-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex items-start gap-2.5 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex items-start gap-2.5 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex items-start gap-2.5 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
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
        </section>
      )}

      <form
        onSubmit={handleRegister}
        aria-labelledby="rate-contract-upload-heading"
        className="modern-card space-y-4 p-4 sm:p-5"
      >
        <div>
          <h2 id="rate-contract-upload-heading" className="flex items-center gap-2 font-semibold">
            <Upload aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Đăng ký tài liệu hợp đồng nguồn (PDF riêng tư)
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Hợp đồng được lưu riêng tư theo phạm vi cửa hàng và tài khoản vận chuyển; mọi quy tắc
            cước sau này sẽ trích dẫn trang/điều khoản từ tài liệu này.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor="doc-carrier-account" className="block text-xs font-semibold">
              Tài khoản vận chuyển *
            </label>
            <CarrierAccountPicker
              token={token}
              id="doc-carrier-account"
              value={carrierAccountId}
              disabled={submitting}
              onChange={(value) => {
                keyRef.current = clientRequestId();
                setCarrierAccountId(value);
              }}
              placeholder="xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx"
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="doc-title" className="block text-xs font-semibold">
              Tên hợp đồng / phụ lục *
            </label>
            <input
              id="doc-title"
              type="text"
              maxLength={200}
              value={title}
              disabled={submitting}
              onChange={(e) => {
                keyRef.current = clientRequestId();
                setTitle(e.target.value);
              }}
              placeholder="VD: Phụ lục giá GHN Q4/2026"
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="doc-version" className="block text-xs font-semibold">
              Nhãn phiên bản (tối đa 32 ký tự) *
            </label>
            <input
              id="doc-version"
              type="text"
              maxLength={32}
              value={version}
              disabled={submitting}
              onChange={(e) => {
                keyRef.current = clientRequestId();
                setVersion(e.target.value);
              }}
              placeholder="VD: 2026-Q4-v1"
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="doc-effective-from" className="block text-xs font-semibold">
              Hiệu lực từ ngày *
            </label>
            <input
              id="doc-effective-from"
              type="date"
              value={effectiveFrom}
              disabled={submitting}
              onChange={(e) => {
                keyRef.current = clientRequestId();
                setEffectiveFrom(e.target.value);
              }}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="doc-effective-to" className="block text-xs font-semibold">
              Hiệu lực đến ngày (tùy chọn)
            </label>
            <input
              id="doc-effective-to"
              type="date"
              value={effectiveTo}
              disabled={submitting}
              onChange={(e) => {
                keyRef.current = clientRequestId();
                setEffectiveTo(e.target.value);
              }}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="doc-pdf-file" className="block text-xs font-semibold">
              Tệp hợp đồng PDF (tối đa 10 MB) *
            </label>
            <input
              id="doc-pdf-file"
              type="file"
              accept="application/pdf,.pdf"
              disabled={submitting}
              onChange={handleFileChange}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
        </div>

        {selectedFile && (
          <p className="text-xs text-(--text-secondary)">
            Đã chọn: <span className="font-mono font-semibold">{selectedFile.name}</span> (
            {formatBytes(selectedFile.size)})
          </p>
        )}
        {fileError && (
          <p role="alert" className="text-xs text-(--status-risk-text)">
            {fileError}
          </p>
        )}
        {!dateRangeValid && (
          <p role="alert" className="text-xs text-(--status-risk-text)">
            Ngày kết thúc hiệu lực không được trước ngày bắt đầu.
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            className="btn-primary"
            disabled={!canSubmit}
            aria-busy={submitting}
          >
            {submitting ? 'Đang tải lên & đăng ký…' : 'Đăng ký hợp đồng nguồn'}
          </button>
        </div>
      </form>

      {state.kind === 'loading' && <LoadingPanel label="Đang tải danh sách tài liệu hợp đồng…" />}
      {state.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Bạn chưa được cấp quyền xem tài liệu hợp đồng cước vận chuyển."
          correlationId={state.correlationId}
          links={[{ href: '/reconciliation/rates', label: 'Về bảng giá đối soát' }]}
        />
      )}
      {state.kind === 'error' && (
        <ErrorPanel
          title="Không tải được tài liệu hợp đồng"
          error={{ message: state.message, correlationId: state.correlationId ?? '' }}
          onRetry={triggerReload}
        />
      )}

      {state.kind === 'ready' && (
        <section
          aria-labelledby="rate-contracts-list-heading"
          className="modern-card space-y-4 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="rate-contracts-list-heading" className="flex items-center gap-2 font-semibold">
              <FileText aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
              Danh sách hợp đồng nguồn ({state.items.length})
            </h2>
            <div className="flex items-center gap-2">
              <CorrelationId value={state.correlationId} />
              <button
                type="button"
                className="btn-secondary inline-flex items-center gap-1.5 text-xs"
                onClick={triggerReload}
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                Tải lại
              </button>
            </div>
          </div>

          {state.items.length === 0 ? (
            <p className="text-sm text-(--text-secondary)">
              Chưa có tài liệu hợp đồng nguồn nào trong phạm vi tài khoản vận chuyển của bạn.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table
                aria-labelledby="rate-contracts-list-heading"
                className="w-full min-w-max text-sm"
              >
                <thead className="text-(--text-secondary)">
                  <tr>
                    <th scope="col" className="pb-2 pr-3 text-left">
                      Hợp đồng & Phiên bản
                    </th>
                    <th scope="col" className="pb-2 px-2 text-left">
                      Hiệu lực
                    </th>
                    <th scope="col" className="pb-2 px-2 text-left">
                      Tệp PDF & Kiểm tra
                    </th>
                    <th scope="col" className="pb-2 px-2 text-left">
                      Trạng thái
                    </th>
                    <th scope="col" className="pb-2 pl-2 text-right">
                      Ngày tạo
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {state.items.map((doc) => (
                    <tr key={doc.id} className="border-t border-(--border-subtle)">
                      <th scope="row" className="py-2.5 pr-3 text-left">
                        <div className="font-semibold">{doc.title}</div>
                        <div className="font-mono text-xs text-(--text-secondary)">
                          v: {doc.version}
                        </div>
                      </th>
                      <td className="py-2.5 px-2 font-mono text-xs">
                        {doc.effective_from} → {doc.effective_to ?? 'Không giới hạn'}
                      </td>
                      <td className="py-2.5 px-2 text-xs">
                        <div className="font-mono">{doc.file.file_name}</div>
                        <div className="text-(--text-secondary)">
                          {formatBytes(doc.file.size_bytes)} · SHA-256:{' '}
                          <span className="font-mono">{doc.file.checksum_sha256.slice(0, 12)}</span>{' '}
                          · Heuristic OK
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        <span className="inline-flex rounded-full border border-(--status-warn-border) bg-(--status-warn-bg) px-2 py-0.5 text-xs font-semibold text-(--status-warn-text)">
                          Nháp (DRAFT)
                        </span>
                      </td>
                      <td className="py-2.5 pl-2 text-right tabular-nums text-xs text-(--text-secondary)">
                        {formatDateTime(doc.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(state.page > 1 || state.items.length === state.pageSize) && (
            <div className="flex items-center justify-between border-t border-(--border-subtle) pt-3 text-sm">
              <span className="text-(--text-secondary)">Trang {state.page}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={state.page <= 1}
                  onClick={() => {
                    setState({ kind: 'loading' });
                    setPage((p) => Math.max(1, p - 1));
                  }}
                >
                  Trang trước
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={state.items.length < state.pageSize}
                  onClick={() => {
                    setState({ kind: 'loading' });
                    setPage((p) => p + 1);
                  }}
                >
                  Trang sau
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
