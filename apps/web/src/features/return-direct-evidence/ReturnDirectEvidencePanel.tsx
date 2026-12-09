'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  bytesToBase64,
  captureReturnDirectEvidence,
  isPngBytes,
  listReturnDirectEvidence,
  type ReturnDirectEvidence,
  sha256Hex,
  validateCaptureInput,
} from './return-direct-evidence-api';

type ListState =
  | { kind: 'loading' }
  | { kind: 'ready'; items: ReturnDirectEvidence[]; correlationId: string | null }
  | { kind: 'forbidden'; code: string | null; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

interface PendingCapture {
  fileName: string;
  contentBase64: string;
  checksumSha256: string;
  fileSize: number;
  idempotencyKey: string;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ret-ev-${Math.random().toString(36).slice(2, 12)}`;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function describeCaptureFailure(kind: string, code: string | null): string {
  if (kind === 'too_large') {
    return 'Tệp PNG vượt quá dung lượng cho phép tải lên.';
  }
  if (code === 'WAYBILL_MISSING') {
    return 'Phiếu hoàn chưa có mã vận đơn nên chưa thể ghi nhận bằng chứng trực tiếp.';
  }
  if (code === 'IDEMPOTENCY_CONFLICT') {
    return 'Khóa chống trùng (Idempotency-Key) đã được dùng cho tệp khác. Hãy chọn lại tệp mới.';
  }
  if (code === 'CHECKSUM_MISMATCH') {
    return 'Mã băm SHA-256 không khớp với dữ liệu tệp gốc gửi lên.';
  }
  if (code === 'INVALID_FILE_TYPE') {
    return 'Chỉ chấp nhận ảnh PNG gốc (image/png).';
  }
  if (kind === 'validation') {
    return 'Dữ liệu ảnh gửi lên không hợp lệ.';
  }
  if (kind === 'network') {
    return 'Mất kết nối mạng — dữ liệu ảnh và khóa Idempotency-Key vẫn được giữ nguyên để gửi lại an toàn.';
  }
  return 'Máy chủ tạm thời không ghi nhận được bằng chứng — có thể bấm gửi lại với cùng khóa chống trùng.';
}

function ReturnDirectEvidenceWorkspace({
  returnId,
  token,
  onSessionInvalid,
}: {
  returnId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [listState, setListState] = useState<ListState>({ kind: 'loading' });
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pending, setPending] = useState<PendingCapture | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [captureNotice, setCaptureNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
    correlationId: string | null;
    retryable: boolean;
  } | null>(null);

  const navLinks = [
    { href: `/returns/${encodeURIComponent(returnId)}/custody`, label: 'Chuỗi bàn giao hàng hoàn' },
    { href: '/returns/expected', label: 'Danh sách đơn hoàn dự kiến' },
    { href: '/returns/scan', label: 'Quét nhận hoàn' },
  ];

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void listReturnDirectEvidence(token, returnId, controller.signal)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        if (!res.ok) {
          if (res.kind === 'unauthorized') {
            onSessionInvalid(session, res.correlationId);
            return;
          }
          if (res.kind === 'forbidden') {
            setListState({
              kind: 'forbidden',
              code: res.code,
              correlationId: res.correlationId,
            });
            return;
          }
          if (res.kind === 'not_found') {
            setListState({ kind: 'not_found', correlationId: res.correlationId });
            return;
          }
          setListState({
            kind: 'error',
            message:
              res.kind === 'network'
                ? 'Không thể kết nối máy chủ để tải bằng chứng hàng hoàn.'
                : 'Không thể tải danh sách bằng chứng trực tiếp (nhật ký truy cập cần ghi nhận trước khi trả dữ liệu).',
            correlationId: res.correlationId,
          });
          return;
        }
        setListState({ kind: 'ready', items: res.data, correlationId: res.correlationId });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        setListState({
          kind: 'error',
          message: 'Không thể tải danh sách bằng chứng trực tiếp.',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [onSessionInvalid, reloadNonce, returnId, token]);

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setCaptureNotice(null);
    if (!file) {
      setPending(null);
      setFileError(null);
      return;
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (file.type !== 'image/png' || !isPngBytes(bytes)) {
      setPending(null);
      setFileError('Vui lòng chọn tệp ảnh PNG gốc hợp lệ (image/png).');
      return;
    }
    const hash = await sha256Hex(bytes);
    setFileError(null);
    setPending({
      fileName: file.name,
      contentBase64: bytesToBase64(bytes),
      checksumSha256: hash,
      fileSize: bytes.byteLength,
      idempotencyKey: makeIdempotencyKey(),
    });
  }

  async function submitCapture() {
    if (!pending) {
      setFileError('Vui lòng chọn một tệp PNG trước khi lưu bằng chứng.');
      return;
    }
    const valErr = validateCaptureInput({
      fileName: pending.fileName,
      mimeType: 'image/png',
      contentBase64: pending.contentBase64,
      checksumSha256: pending.checksumSha256,
    });
    if (valErr) {
      setFileError(valErr);
      return;
    }

    const session = beginLedgerSession(token);
    setSubmitting(true);
    setFileError(null);
    setCaptureNotice(null);
    try {
      const res = await captureReturnDirectEvidence(
        token,
        returnId,
        {
          file_name: pending.fileName,
          mime_type: 'image/png',
          content_base64: pending.contentBase64,
          checksum_sha256: pending.checksumSha256,
        },
        pending.idempotencyKey
      );
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setListState({ kind: 'forbidden', code: res.code, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'not_found') {
          setListState({ kind: 'not_found', correlationId: res.correlationId });
          return;
        }
        // Per UI states spec: keep pending capture + idempotency key on 5xx/network for safe resend
        if (!res.retryable) setPending(null);
        setCaptureNotice({
          tone: 'error',
          message: describeCaptureFailure(res.kind, res.code),
          correlationId: res.correlationId,
          retryable: res.retryable,
        });
        return;
      }

      const captured = res.data;
      setPending(null);
      setCaptureNotice({
        tone: 'success',
        message: `Đã ghi nhận bằng chứng cho vận đơn ${captured.waybill} lúc ${captured.server_captured_at} (SHA-256: ${captured.checksum_sha256.slice(0, 12)}…).`,
        correlationId: res.correlationId,
        retryable: false,
      });
      setListState((prev) =>
        prev.kind === 'ready'
          ? {
              ...prev,
              items: prev.items.some((i) => i.id === captured.id)
                ? prev.items
                : [...prev.items, captured],
            }
          : prev
      );
    } finally {
      if (isCurrentSession(session)) setSubmitting(false);
    }
  }

  if (listState.kind === 'loading') {
    return <p className="text-sm text-slate-600">Đang tải danh sách bằng chứng trực tiếp...</p>;
  }

  if (listState.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={
          listState.code === 'SCOPE_FORBIDDEN'
            ? 'Phiếu hoàn nằm ngoài phạm vi kho/chi nhánh được cấp quyền của bạn.'
            : 'Tài khoản chưa được cấp quyền nhận hàng hoàn & chụp bằng chứng (shipment:receive_return hoặc iam:shop_config).'
        }
        correlationId={listState.correlationId}
        links={navLinks}
      />
    );
  }

  if (listState.kind === 'not_found') {
    return (
      <div
        role="alert"
        className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-2"
      >
        <p className="font-semibold">Không tìm thấy phiếu hoàn thuộc shop của bạn.</p>
        {listState.correlationId ? <CorrelationId value={listState.correlationId} /> : null}
        <Link href="/returns/expected" className="btn-secondary inline-flex">
          Về danh sách đơn hoàn dự kiến
        </Link>
      </div>
    );
  }

  if (listState.kind === 'error') {
    return (
      <ErrorPanel
        title="Không thể tải bằng chứng trực tiếp"
        error={{ message: listState.message, correlationId: listState.correlationId }}
        onRetry={() => {
          setListState({ kind: 'loading' });
          setReloadNonce((n) => n + 1);
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Máy chủ tự cố định mã vận đơn, người chụp, thời gian máy chủ và mã băm SHA-256 trên tệp
          PNG gốc bất biến (ADR-005, ADR-007). Mọi lần xem danh sách đều ghi nhật ký truy cập.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Capture form */}
      <section
        aria-labelledby="ret04-capture-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="ret04-capture-heading" className="text-base font-semibold text-slate-900">
          Chụp / tải ảnh bằng chứng trực tiếp (PNG gốc)
        </h2>

        <div>
          <label htmlFor="ret04-png-input" className="block text-sm font-medium text-slate-700">
            Chọn ảnh PNG gốc của kiện hoàn (image/png)
          </label>
          <input
            id="ret04-png-input"
            type="file"
            accept="image/png"
            onChange={(e) => void handleFileChange(e)}
            className="mt-1 block w-full text-sm text-slate-700"
          />
        </div>

        {pending ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 space-y-1">
            <p className="font-semibold text-slate-900">
              {pending.fileName} ({formatBytes(pending.fileSize)})
            </p>
            <p className="font-mono">SHA-256: {pending.checksumSha256}</p>
            <p className="font-mono">Idempotency-Key: {pending.idempotencyKey}</p>
          </div>
        ) : null}

        {fileError ? (
          <p role="alert" className="text-sm font-medium text-rose-700">
            {fileError}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={submitting || !pending}
            onClick={() => void submitCapture()}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? 'Đang lưu bằng chứng...' : 'Ghi nhận bằng chứng trực tiếp'}
          </button>
        </div>

        {captureNotice ? (
          <div
            role={captureNotice.tone === 'error' ? 'alert' : 'status'}
            className={`rounded-lg border p-3 text-sm space-y-1 ${
              captureNotice.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-950'
            }`}
          >
            <p className="font-medium">{captureNotice.message}</p>
            {captureNotice.retryable && pending ? (
              <button
                type="button"
                onClick={() => void submitCapture()}
                className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-50"
              >
                Gửi lại với cùng khóa chống trùng
              </button>
            ) : null}
            {captureNotice.correlationId ? (
              <CorrelationId value={captureNotice.correlationId} />
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Evidence list */}
      <section
        aria-labelledby="ret04-list-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="ret04-list-heading" className="text-base font-semibold text-slate-900">
            Bằng chứng đã ghi nhận ({listState.items.length})
          </h2>
          <button
            type="button"
            onClick={() => {
              setListState({ kind: 'loading' });
              setReloadNonce((n) => n + 1);
            }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Làm mới
          </button>
        </div>

        {listState.items.length === 0 ? (
          <p className="text-sm text-slate-600">
            Chưa có bằng chứng trực tiếp nào cho phiếu hoàn này.
          </p>
        ) : (
          <div
            role="region"
            aria-label="Bảng bằng chứng đã ghi nhận"
            tabIndex={0}
            className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
          >
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Mã vận đơn</th>
                  <th className="py-2 pr-3">Thời gian máy chủ</th>
                  <th className="py-2 pr-3">Định dạng / Kích thước</th>
                  <th className="py-2 pr-3">SHA-256 gốc</th>
                  <th className="py-2">Người chụp (UUID)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {listState.items.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 pr-3 font-mono text-xs font-semibold text-slate-900">
                      {item.waybill}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">
                      {item.server_captured_at}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-slate-700">
                      {item.mime_type} · {formatBytes(item.file_size)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">
                      {item.checksum_sha256.slice(0, 16)}…
                    </td>
                    <td className="py-2.5 font-mono text-xs text-slate-600">
                      {item.actor_user_id}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {listState.correlationId ? <CorrelationId value={listState.correlationId} /> : null}
      </section>
    </div>
  );
}

export function ReturnDirectEvidencePanel({ returnId }: { returnId: string }) {
  return (
    <SessionScreen
      title="Bằng chứng trực tiếp khi nhận hàng hoàn"
      intro="Tải ảnh PNG gốc của kiện hàng hoàn với kiểm tra SHA-256 và khóa chống trùng, đồng thời xem danh sách bằng chứng bất biến đã ghi nhận trên máy chủ."
    >
      {(token, onSessionInvalid) => (
        <ReturnDirectEvidenceWorkspace
          returnId={returnId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
