'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  ownerChangeIn,
  ownerEpoch,
  type SessionOwner,
  stillOwns,
} from '../claim-policies/session-request';
import {
  EvidenceError,
  postClaimEvidence,
  postDiscrepancyEvidence,
  postStatementEvidence,
} from './evidence-api';
import {
  createEvidenceCommand,
  EVIDENCE_FILE_ACCEPT,
  type EvidenceCommand,
  type EvidenceUploadProblem,
  STATEMENT_EVIDENCE_FILE_ACCEPT,
} from './evidence-command';

const FILE_PROBLEM: Record<EvidenceUploadProblem, string> = {
  ref_empty: 'Không xác định được hồ sơ khiếu nại.',
  ref_invalid: 'Mã hồ sơ khiếu nại không hợp lệ.',
  file_missing: 'Chọn một ảnh để tải lên.',
  file_empty: 'Tệp rỗng.',
  too_large: 'Ảnh vượt quá 10 MB.',
  unsupported_format: 'Chọn ảnh PNG, JPEG hoặc WebP có nội dung và phần mở rộng khớp nhau.',
};

const FAILED = {
  rejected: 'Máy chủ không chấp nhận ảnh hoặc hồ sơ khiếu nại này.',
  failed: 'Kho lưu trữ không nhận ảnh. Vui lòng thử lại.',
  conflict: 'Yêu cầu không còn dùng được. Hãy kiểm tra danh sách tệp trước khi tải lại.',
  unavailable: 'Chưa rõ ảnh đã được lưu hay chưa. Gửi lại sẽ dùng đúng ảnh và mã yêu cầu.',
  forbidden: 'Bạn không có quyền tải ảnh lên hồ sơ khiếu nại này.',
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
};

const STATEMENT_FILE_PROBLEM: Record<EvidenceUploadProblem, string> = {
  ref_empty: 'Không xác định được bảng kê.',
  ref_invalid: 'Mã bảng kê không hợp lệ.',
  file_missing: 'Chọn một tệp để tải lên.',
  file_empty: 'Tệp rỗng.',
  too_large: 'Tệp vượt quá 10 MB.',
  unsupported_format: 'Chọn tệp CSV UTF-8, XLSX hoặc ảnh PNG, JPEG, WebP có định dạng phù hợp.',
};

const STATEMENT_FAILED = {
  rejected: 'Máy chủ không chấp nhận tệp. Chọn lại tệp phù hợp rồi tải lên.',
  failed: 'Kho lưu trữ không nhận tệp. Vui lòng thử lại.',
  conflict: 'Yêu cầu không còn dùng được. Hãy kiểm tra danh sách tệp trước khi tải lại.',
  unavailable: 'Chưa rõ tệp đã được lưu hay chưa. Gửi lại sẽ dùng đúng tệp và mã yêu cầu.',
  forbidden: 'Bạn không có quyền tải tệp lên bảng kê này.',
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
};

const DISCREPANCY_FILE_PROBLEM = {
  ...FILE_PROBLEM,
  ref_empty: 'Không xác định được phát hiện.',
  ref_invalid: 'Mã phát hiện không hợp lệ.',
};

const DISCREPANCY_FAILED = {
  ...FAILED,
  rejected: 'Máy chủ không chấp nhận ảnh hoặc phát hiện này.',
  forbidden: 'Bạn không có quyền tải ảnh lên phát hiện này.',
};

const uploadBehavior = {
  CLAIM: { problems: FILE_PROBLEM, messages: FAILED, post: postClaimEvidence },
  STATEMENT: {
    problems: STATEMENT_FILE_PROBLEM,
    messages: STATEMENT_FAILED,
    post: postStatementEvidence,
  },
  DISCREPANCY: {
    problems: DISCREPANCY_FILE_PROBLEM,
    messages: DISCREPANCY_FAILED,
    post: postDiscrepancyEvidence,
  },
};

export function ScopedEvidenceUpload({
  owner,
  entityId,
  entityType,
  allowed,
  onSessionInvalid,
  onScopeForbidden,
  onAmbiguousRejection,
  initialError,
  onUploaded,
  inputId,
}: {
  owner: SessionOwner;
  entityId: string;
  entityType: Exclude<EvidenceCommand['entityType'], 'RETURN'>;
  allowed: boolean;
  onSessionInvalid: (correlationId: string) => void;
  onScopeForbidden?: (correlationId: string) => void;
  onAmbiguousRejection?: (error: EvidenceError) => void;
  initialError?: EvidenceError;
  onUploaded: () => void;
  inputId?: string;
}) {
  const sizeHintId = useId();
  const isStatement = entityType === 'STATEMENT';
  const kind = isStatement ? 'tệp' : 'ảnh';
  const { problems, messages, post } = uploadBehavior[entityType];
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const preparing = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [frozen, setFrozen] = useState<EvidenceCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<EvidenceError | null>(initialError ?? null);
  const [saved, setSaved] = useState<string | null>(null);
  const locked = error?.kind === 'forbidden';

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!ownerChangeIn(event)) return;
      active.current?.abort();
      setFile(null);
      setFrozen(null);
      setSaved(null);
      setBusy(false);
      setError(null);
      setProblem(null);
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      active.current?.abort();
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const since = ownerEpoch();
    if (!allowed || preparing.current || locked || !stillOwns(owner, since)) return;
    const request = new AbortController();
    active.current = request;
    preparing.current = true;
    setBusy(true);
    setError(null);
    setSaved(null);
    setProblem(null);
    try {
      const result = frozen
        ? { command: frozen }
        : await createEvidenceCommand(entityId, file, entityType);
      if (request.signal.aborted || !stillOwns(owner, since)) return;
      if ('problem' in result) {
        setProblem(problems[result.problem]);
        return;
      }
      const { command } = result;
      setFrozen(command);
      const uploaded = await post(owner, command, request.signal);
      if (request.signal.aborted || !stillOwns(owner, since)) return;
      setFrozen(null);
      setFile(null);
      if (input.current) input.current.value = '';
      setSaved(uploaded.fileName);
      onUploaded();
    } catch (caught) {
      if (request.signal.aborted || !stillOwns(owner, since)) return;
      if (!(caught instanceof EvidenceError)) {
        setProblem(`Không đọc được ${kind} đã chọn. Vui lòng chọn lại.`);
        setFrozen(null);
        return;
      }
      if (caught.kind === 'unauthenticated') {
        onSessionInvalid(caught.correlationId);
        return;
      }
      if (caught.kind === 'forbidden' && onScopeForbidden) {
        onScopeForbidden(caught.correlationId);
        return;
      }
      if (caught.kind === 'rejected' && caught.detail === null && onAmbiguousRejection) {
        setFile(null);
        if (input.current) input.current.value = '';
        onAmbiguousRejection(caught);
      }
      if (caught.kind !== 'unavailable' && !(caught.kind === 'forbidden' && frozen)) {
        setFrozen(null);
      }
      setError(caught);
    } finally {
      preparing.current = false;
      if (!request.signal.aborted) setBusy(false);
    }
  };

  if (!allowed) return null;
  return (
    <form
      onSubmit={(event) => void submit(event)}
      className={
        isStatement ? 'space-y-3 text-sm' : 'space-y-3 border-t border-(--border-subtle) pt-3'
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="w-full min-w-0 space-y-1 sm:w-auto sm:flex-1">
          <span className="block font-semibold">
            {isStatement
              ? 'Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)'
              : 'Ảnh đính kèm (PNG, JPEG, WebP)'}
          </span>
          <span className="modern-input relative flex w-full min-w-0 items-center gap-2 focus-within:ring-2">
            <span aria-hidden="true" className="shrink-0 font-medium">
              Chọn tệp
            </span>
            <span aria-hidden="true" className="min-w-0 truncate text-(--text-secondary)">
              {file?.name ?? 'Chưa chọn tệp'}
            </span>
            <input
              id={inputId}
              ref={input}
              type="file"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
              aria-describedby={sizeHintId}
              accept={isStatement ? STATEMENT_EVIDENCE_FILE_ACCEPT : EVIDENCE_FILE_ACCEPT}
              disabled={busy || frozen !== null || locked}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </span>
        </label>
        <button type="submit" className="btn-primary" disabled={locked} aria-disabled={busy}>
          {busy ? `Đang tải ${kind}…` : frozen ? `Gửi lại đúng ${kind} này` : `Tải ${kind} lên`}
        </button>
      </div>
      <p id={sizeHintId} className="text-(--text-secondary)">
        Tối đa 10 MB mỗi {kind}.{isStatement && ' Tệp XLSX chỉ nhận dữ liệu, không có công thức.'}
      </p>
      {problem && (
        <p role="alert" className="text-(--status-risk-text)">
          {problem}
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="space-y-1 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3"
        >
          <p>{messages[error.kind]}</p>
          {locked && frozen && (
            <p>
              {isStatement ? 'Tệp' : 'Ảnh'} trước đó có thể đã được lưu. Hãy kiểm tra danh sách tệp.
            </p>
          )}
          <CorrelationId disclosure={isStatement} value={error.correlationId} />
        </div>
      )}
      {saved && (
        <p role="status" className="wrap-break-word text-(--status-ok-text)">
          Đã lưu {kind} <strong>{saved}</strong>.
        </p>
      )}
    </form>
  );
}
