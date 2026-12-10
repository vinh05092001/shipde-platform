'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Camera, FileImage, HardDrive, RefreshCw } from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatTime } from '@/features/tracking/labels';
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
    return 'Lần gửi này đã được dùng cho một tệp khác. Hãy chọn lại tệp.';
  }
  if (code === 'CHECKSUM_MISMATCH') {
    return 'Mã băm SHA-256 không khớp với dữ liệu tệp gốc gửi lên.';
  }
  if (code === 'INVALID_FILE_TYPE') {
    return 'Chỉ chấp nhận ảnh PNG gốc.';
  }
  if (kind === 'validation') {
    return 'Dữ liệu ảnh gửi lên không hợp lệ.';
  }
  if (kind === 'network') {
    return 'Mất kết nối mạng. Ảnh đã chọn được giữ lại để gửi lại an toàn.';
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
      setFileError('Vui lòng chọn tệp ảnh PNG gốc hợp lệ.');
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
        message: `Đã ghi nhận bằng chứng cho vận đơn ${captured.waybill} lúc ${formatTime(captured.server_captured_at)} (SHA-256: ${captured.checksum_sha256.slice(0, 12)}…).`,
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

  const reloadList = () => {
    setListState({ kind: 'loading' });
    setReloadNonce((n) => n + 1);
  };

  if (listState.kind === 'loading') {
    return <LoadingPanel label="Đang tải danh sách bằng chứng trực tiếp..." />;
  }

  if (listState.kind === 'forbidden') {
    return (
      <SectionCard testId="state-forbidden">
        <EmptyState
          variant="plain"
          kind="forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description={
            listState.code === 'SCOPE_FORBIDDEN'
              ? 'Phiếu hoàn nằm ngoài phạm vi kho/chi nhánh được cấp quyền của bạn.'
              : 'Tài khoản chưa được cấp quyền nhận hàng hoàn và chụp bằng chứng.'
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {navLinks.map(({ href, label }) => (
                <Link key={href} href={href} className="btn-secondary">
                  {label}
                </Link>
              ))}
            </div>
          }
        />
        <CorrelationId disclosure value={listState.correlationId} />
      </SectionCard>
    );
  }

  if (listState.kind === 'not_found') {
    return (
      <SectionCard>
        <EmptyState
          variant="plain"
          kind="error"
          title="Không tìm thấy phiếu hoàn thuộc shop của bạn."
          action={
            <Link href="/returns/expected" className="btn-secondary inline-flex">
              Về danh sách đơn hoàn dự kiến
            </Link>
          }
        />
        <CorrelationId disclosure value={listState.correlationId} />
      </SectionCard>
    );
  }

  if (listState.kind === 'error') {
    return (
      <SectionCard testId="state-error">
        <EmptyState
          variant="plain"
          kind="error"
          title="Không thể tải bằng chứng trực tiếp"
          description={listState.message}
          action={
            <button type="button" className="btn-secondary" onClick={reloadList}>
              Thử lại
            </button>
          }
        />
        <CorrelationId disclosure value={listState.correlationId} />
      </SectionCard>
    );
  }

  const itemCount = listState.items.length;
  const totalBytes = listState.items.reduce((sum, item) => sum + item.file_size, 0);
  return (
    <div className="min-w-0 space-y-4">
      <nav aria-label="Điều hướng hàng hoàn" className="flex flex-wrap gap-2 text-sm">
        {navLinks.map(({ href, label }) => (
          <Link key={href} href={href} className="btn-secondary">
            {label}
          </Link>
        ))}
      </nav>
      <section aria-label="Tóm tắt bằng chứng" className="grid min-w-0 gap-3 sm:grid-cols-2">
        <StatCard
          label="Ảnh đã ghi nhận"
          value={itemCount}
          tone={itemCount ? 'ok' : 'neutral'}
          icon={FileImage}
        />
        <StatCard
          label="Dung lượng ảnh"
          value={formatBytes(totalBytes)}
          tone={totalBytes ? 'info' : 'neutral'}
          icon={HardDrive}
        />
      </section>

      <SectionCard
        title="Chụp / tải ảnh bằng chứng trực tiếp (PNG gốc)"
        icon={Camera}
        description="Máy chủ lưu ảnh PNG gốc và ghi lại mã vận đơn, người chụp, thời điểm và mã kiểm tra ảnh. Mỗi lần xem danh sách đều được ghi nhật ký."
      >
        <div className="space-y-4">
          <div className="min-w-0">
            <label htmlFor="ret04-png-input" className="block text-sm font-medium">
              Chọn ảnh PNG gốc của kiện hoàn
            </label>
            <input
              id="ret04-png-input"
              type="file"
              accept="image/png"
              onChange={(e) => void handleFileChange(e)}
              className="mt-1 block w-full min-w-0 text-sm text-(--text-secondary) file:mr-2 file:rounded-md file:border file:border-(--border-subtle) file:bg-(--bg-subtle) file:px-3 file:py-2 file:font-medium file:text-(--text-primary)"
            />
          </div>

          {pending ? (
            <div className="min-w-0 space-y-1 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3 text-sm">
              <StatusBadge
                tone={submitting ? 'neutral' : 'info'}
                label={submitting ? 'Đang lưu' : 'Sẵn sàng để lưu'}
              />
              <p className="line-clamp-2 break-words font-semibold" title={pending.fileName}>
                {pending.fileName} ({formatBytes(pending.fileSize)})
              </p>
              <details className="text-xs text-(--text-secondary)">
                <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                <p className="break-all font-mono">SHA-256: {pending.checksumSha256}</p>
              </details>
            </div>
          ) : null}

          {fileError ? (
            <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
              {fileError}
            </p>
          ) : null}

          <button
            type="button"
            disabled={submitting || !pending}
            onClick={() => void submitCapture()}
            className="btn-primary inline-flex items-center gap-2"
          >
            <Camera aria-hidden="true" size={16} />
            {submitting ? 'Đang lưu bằng chứng...' : 'Ghi nhận bằng chứng trực tiếp'}
          </button>

          {captureNotice ? (
            <div
              role={captureNotice.tone === 'error' ? 'alert' : 'status'}
              className={`space-y-2 rounded-lg border p-3 text-sm ${
                captureNotice.tone === 'error'
                  ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                  : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
              }`}
            >
              <p className="font-medium">{captureNotice.message}</p>
              {captureNotice.retryable && pending ? (
                <button
                  type="button"
                  onClick={() => void submitCapture()}
                  className="btn-secondary"
                >
                  Gửi lại với cùng khóa chống trùng
                </button>
              ) : null}
              <CorrelationId disclosure value={captureNotice.correlationId} />
            </div>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard
        title={`Bằng chứng đã ghi nhận (${itemCount})`}
        icon={FileImage}
        actions={
          <button
            type="button"
            onClick={reloadList}
            className="btn-secondary inline-flex items-center gap-2"
          >
            <RefreshCw aria-hidden="true" size={16} />
            Làm mới
          </button>
        }
      >
        {itemCount === 0 ? (
          <EmptyState
            variant="plain"
            title="Chưa có bằng chứng trực tiếp nào cho phiếu hoàn này."
          />
        ) : (
          <div
            role="region"
            aria-label="Bảng bằng chứng đã ghi nhận"
            tabIndex={0}
            className="min-w-0 overflow-x-auto rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
          >
            <table role="table" className="block w-full text-left text-sm md:table md:table-fixed">
              <thead
                role="rowgroup"
                className="sr-only text-(--text-secondary) md:not-sr-only md:table-header-group"
              >
                <tr role="row" className="border-b border-(--border-subtle)">
                  <th role="columnheader" scope="col" className="py-2 pr-3">
                    Mã vận đơn
                  </th>
                  <th role="columnheader" scope="col" className="py-2 pr-3">
                    Thời gian máy chủ
                  </th>
                  <th role="columnheader" scope="col" className="py-2 pr-3 text-right">
                    Định dạng / Kích thước
                  </th>
                  <th role="columnheader" scope="col" className="py-2 pr-3">
                    Mã kiểm tra ảnh
                  </th>
                  <th role="columnheader" scope="col" className="py-2">
                    Người chụp
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="grid gap-2 md:table-row-group">
                {listState.items.map((item) => (
                  <tr
                    key={item.id}
                    role="row"
                    className="grid min-w-0 gap-2 rounded-lg border border-(--border-subtle) p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
                  >
                    <EvidenceCell label="Mã vận đơn" value={item.waybill} />
                    <EvidenceCell
                      label="Thời gian máy chủ"
                      value={formatTime(item.server_captured_at)}
                    />
                    <EvidenceCell
                      label="Định dạng / Kích thước"
                      value={`PNG · ${formatBytes(item.file_size)}`}
                      alignEnd
                    />
                    <EvidenceCell
                      label="Mã kiểm tra ảnh"
                      value={`${item.checksum_sha256.slice(0, 16)}…`}
                    />
                    <EvidenceCell
                      label="Người chụp"
                      value={`Người dùng · …${item.actor_user_id.slice(-6)}`}
                    />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listState.correlationId && (
          <div className="mt-4">
            <CorrelationId disclosure value={listState.correlationId} />
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function EvidenceCell({
  label,
  value,
  alignEnd = false,
}: {
  label: string;
  value: string;
  alignEnd?: boolean;
}) {
  return (
    <td
      role="cell"
      className={`grid min-w-0 grid-cols-2 items-start gap-2 py-1 md:table-cell md:py-2 md:pr-3 ${alignEnd ? 'text-right tabular-nums' : ''}`}
    >
      <span aria-hidden="true" className="text-left font-medium text-(--text-secondary) md:hidden">
        {label}
      </span>
      <span className="line-clamp-2 min-w-0 break-words" title={value}>
        {value}
      </span>
    </td>
  );
}

export function ReturnDirectEvidencePanel({ returnId }: { returnId: string }) {
  return (
    <SessionScreen
      title="Bằng chứng trực tiếp khi nhận hàng hoàn"
      headerIcon={Camera}
      discloseReference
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
