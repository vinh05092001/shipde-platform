'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import {
  loadUploadAccess,
  type EvidenceError,
  type EvidenceFailure,
  type RejectCode,
  type UploadAccess,
} from './evidence-api';
import {
  createEvidenceCommand,
  RETURN_EVIDENCE_FILE_ACCEPT,
  type EvidenceUploadProblem,
} from './evidence-command';
import { useReturnEvidence } from './useReturnEvidence';

const PROBLEM_TEXT: Record<EvidenceUploadProblem, string> = {
  ref_empty: 'Nhập mã vận đơn hoặc mã hồ sơ hàng hoàn.',
  ref_invalid: 'Mã tối đa 255 ký tự và không chứa ký tự điều khiển.',
  file_missing: 'Chọn tệp PNG, JPEG, WebP hoặc PDF.',
  unsupported_format: 'Chỉ nhận PNG, JPEG, WebP hoặc PDF. Đuôi tệp phải khớp với nội dung.',
  file_empty: 'Tệp rỗng (0 byte).',
  too_large: 'Tệp vượt quá 10 MB.',
};

/** Our own copy per failure kind; server messages are never shown. */
const FAILURE_TEXT: Record<EvidenceFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden:
    'Bạn không có quyền tải bằng chứng cho hồ sơ hàng hoàn này (403). Chưa lưu tệp nào. Việc tải tệp đã bị khóa trong phiên này.',
  rejected:
    'Không lưu được: mã hồ sơ hàng hoàn không có trong cửa hàng hoặc dữ liệu không hợp lệ. Chưa lưu tệp nào.',
  conflict:
    'Yêu cầu tải lên đã hết hạn hoặc mã yêu cầu bị dùng lại (409). Chưa lưu tệp nào, hãy tải lại.',
  failed: 'Kho lưu trữ không nhận tệp ở lần tải này. Chưa lưu tệp nào, hãy tải lại.',
  unavailable: 'Chưa nhận được kết quả từ máy chủ.',
};

const REJECT_TEXT: Record<RejectCode, string> = {
  EMPTY_FILE: 'Máy chủ nhận được tệp rỗng. Chưa lưu tệp nào.',
  FILE_TOO_LARGE: 'Tệp vượt giới hạn dung lượng của máy chủ. Chưa lưu tệp nào.',
  INVALID_FILE_TYPE:
    'Máy chủ đã từ chối tệp. Hãy chọn ảnh hợp lệ hoặc xuất lại PDF tĩnh. Chưa lưu tệp nào.',
  CHECKSUM_MISMATCH: 'Mã kiểm tra SHA-256 không khớp: tệp bị thay đổi khi gửi. Chưa lưu tệp nào.',
};

const ACCESS_TEXT = 'Tải bằng chứng hàng hoàn cần quyền nhận hàng hoàn hoặc cấu hình cửa hàng.';

function ErrorNote({ error }: { error: EvidenceError }) {
  return (
    <div
      role="alert"
      data-testid="evidence-error"
      className="space-y-1 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-(--status-risk-text)"
    >
      <p>{error.detail ? REJECT_TEXT[error.detail] : FAILURE_TEXT[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
    </div>
  );
}

const sizeText = (bytes: number) => `${bytes.toLocaleString('vi-VN')} byte`;
const dateText = (iso: string) =>
  new Date(iso).toLocaleDateString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Ho_Chi_Minh',
  });

export function ReturnEvidencePanel() {
  const { user, merchant, token, logout, isHydrating } = useAuth();
  const owner = user ? `${merchant?.id ?? user.merchant_id ?? ''}:${user.id}` : null;
  // logout is a new function on every render; read it through a ref so effects do not refire.
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  });
  const onSignedOut = useCallback(() => signOut.current(), []);
  const { state, submit, retry, dismissDone } = useReturnEvidence(owner, token, onSignedOut);
  const [access, setAccess] = useState<{ token: string; value: UploadAccess } | null>(null);
  const [check, setCheck] = useState(0);
  const [returnRef, setReturnRef] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<EvidenceUploadProblem | null>(null);
  const [preparing, setPreparing] = useState(false);
  const preparingNow = useRef(false);
  // Event audit 08/12 (P2): the rejected field is marked invalid and receives focus.
  const refInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const refProblem = problem === 'ref_empty' || problem === 'ref_invalid';
  const fileProblem = problem !== null && !refProblem;
  useEffect(() => {
    if (preparing || !problem) return;
    (refProblem ? refInput : fileInput).current?.focus();
  }, [preparing, problem, refProblem]);

  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    loadUploadAccess(token, abort.signal).then(
      (value) => {
        if (abort.signal.aborted) return;
        setAccess({ token, value });
        if (value === 'unauthenticated') signOut.current();
      },
      () => undefined
    );
    return () => abort.abort();
  }, [token, check]);

  // Signed out, the console route shows the sign-in view; an unanswered upload stays in memory.
  if (isHydrating || !token || !owner) return null;
  const known = access?.token === token ? access.value : null;
  if (!known || known === 'unauthenticated') return <LoadingPanel label="Đang kiểm tra quyền" />;
  if (known === 'forbidden') {
    return (
      <ForbiddenPanel message={ACCESS_TEXT} links={[]} onRetry={() => setCheck((n) => n + 1)} />
    );
  }
  if (known === 'unavailable') {
    return (
      <ErrorPanel
        title="Không kiểm tra được quyền tải bằng chứng"
        error={{
          message: 'Kiểm tra kết nối rồi thử lại. Chưa có thay đổi nào.',
          correlationId: null,
        }}
        onRetry={() => setCheck((n) => n + 1)}
      />
    );
  }

  const frozen = state.command;
  const busy = state.sending || preparing;
  const editable = !frozen && !busy && !state.locked;

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || preparingNow.current || state.locked) return;
    if (frozen) return retry();
    // The command belongs to the session that clicked; the store refuses it in any other.
    const origin = { owner, token };
    preparingNow.current = true;
    setPreparing(true);
    try {
      const result = await createEvidenceCommand(returnRef, file);
      if ('problem' in result) return setProblem(result.problem);
      setProblem(null);
      submit(result.command, origin);
    } catch {
      setProblem('file_missing');
    } finally {
      preparingNow.current = false;
      setPreparing(false);
    }
  };

  return (
    <section data-testid="evidence-panel" className="modern-card space-y-4 p-4 text-sm">
      <header>
        <h2 className="text-base font-semibold">Tải bằng chứng</h2>
        <p className="text-meta text-(--text-secondary)">
          Lưu ảnh hoặc tài liệu vào hồ sơ của kiện hoàn.
        </p>
      </header>
      <form onSubmit={onSubmit} noValidate className="space-y-3">
        <fieldset disabled={!editable} className="grid gap-3 md:grid-cols-2">
          <label className="block space-y-1">
            <span className="font-semibold">Mã vận đơn hoặc mã hồ sơ hàng hoàn</span>
            <input
              ref={refInput}
              aria-invalid={refProblem && editable ? true : undefined}
              aria-describedby={refProblem && editable ? 'evidence-problem' : undefined}
              className="modern-input w-full font-mono"
              data-testid="evidence-ref"
              value={frozen ? frozen.returnRef : returnRef}
              onChange={(event) => setReturnRef(event.target.value)}
            />
          </label>
          <label className="block space-y-1">
            <span className="font-semibold">Tệp bằng chứng</span>
            <span className="modern-input relative flex w-full min-w-0 items-center gap-2 focus-within:ring-2">
              <span aria-hidden="true" className="shrink-0 font-medium">
                Chọn tệp
              </span>
              <span aria-hidden="true" className="min-w-0 truncate text-(--text-secondary)">
                {file?.name ?? 'PNG, JPEG, WebP hoặc PDF · ≤10 MB'}
              </span>
              <input
                ref={fileInput}
                aria-invalid={fileProblem && editable ? true : undefined}
                aria-describedby={fileProblem && editable ? 'evidence-problem' : undefined}
                type="file"
                accept={RETURN_EVIDENCE_FILE_ACCEPT}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
                data-testid="evidence-file"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </span>
            {frozen && (
              <p className="break-all text-(--text-secondary)" data-testid="evidence-frozen-file">
                Đang giữ tệp: {frozen.fileName}
              </p>
            )}
          </label>
        </fieldset>
        {problem && editable && (
          <p id="evidence-problem" role="alert" className="text-(--status-risk-text)">
            {PROBLEM_TEXT[problem]}
          </p>
        )}
        {state.locked ? (
          <ErrorNote error={state.locked} />
        ) : (
          state.error && !state.uncertain && <ErrorNote error={state.error} />
        )}
        {state.uncertain && !state.sending && (
          <div
            role="alert"
            data-testid="evidence-uncertain"
            className="space-y-1 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3"
          >
            <p className="font-semibold">Chưa rõ tệp đã được lưu hay chưa</p>
            <p>
              {state.locked
                ? 'Tệp có thể đã được lưu. Sau khi đăng nhập lại, bạn có thể gửi lại đúng tệp này với cùng mã yêu cầu.'
                : 'Tệp có thể đã được lưu. Nút bên dưới gửi lại đúng tệp này với cùng mã yêu cầu, nên không lưu hai lần.'}
            </p>
            {!state.locked && <CorrelationId value={state.error?.correlationId ?? null} />}
          </div>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            className="btn-primary"
            data-testid="evidence-submit"
            disabled={!!state.locked}
            aria-disabled={busy}
          >
            {busy ? 'Đang tải tệp…' : frozen ? 'Gửi lại đúng tệp này' : 'Tải tệp bằng chứng'}
          </button>
        </div>
      </form>
      {state.done && (
        <div
          role="status"
          data-testid="evidence-done"
          className="space-y-1 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text)"
        >
          <p>
            Đã lưu tệp <strong className="break-all">{state.done.fileName}</strong> (
            <span className="tabular-nums">{sizeText(state.done.size)}</span>) vào hồ sơ hàng hoàn
            {state.done.expiresAt ? `, lưu đến ${dateText(state.done.expiresAt)}` : ''}.
          </p>
          <details className="space-y-1 text-meta text-(--text-secondary)">
            <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
            <p className="break-all">
              Mã hồ sơ: <code className="font-mono">{state.done.returnRef}</code>
            </p>
            <p className="break-all">
              SHA-256: <code className="font-mono">{state.done.checksum}</code>
            </p>
            <p className="break-all">
              Mã tệp: <code className="font-mono">{state.done.attachmentId}</code>
            </p>
            <CorrelationId value={state.done.correlationId} />
          </details>
          <button type="button" className="btn-secondary" onClick={dismissDone}>
            Đã hiểu
          </button>
        </div>
      )}
    </section>
  );
}
