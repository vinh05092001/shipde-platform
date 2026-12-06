'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  ownerChangeIn,
  ownerEpoch,
  type SessionOwner,
  stillOwns,
} from '../claim-policies/session-request';
import { EvidenceError, postClaimEvidence } from '../return-evidence/evidence-api';
import {
  createEvidenceCommand,
  EVIDENCE_FILE_ACCEPT,
  type EvidenceCommand,
  type EvidenceUploadProblem,
} from '../return-evidence/evidence-command';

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

export function ClaimAttachmentUpload({
  owner,
  claimId,
  allowed,
  onSessionInvalid,
  onUploaded,
}: {
  owner: SessionOwner;
  claimId: string;
  allowed: boolean;
  onSessionInvalid: (correlationId: string) => void;
  onUploaded: () => void;
}) {
  const sizeHintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const preparing = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [frozen, setFrozen] = useState<EvidenceCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<EvidenceError | null>(null);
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
        : await createEvidenceCommand(claimId, file, 'CLAIM');
      if (request.signal.aborted || !stillOwns(owner, since)) return;
      if ('problem' in result) {
        setProblem(FILE_PROBLEM[result.problem]);
        return;
      }
      const { command } = result;
      setFrozen(command);
      const uploaded = await postClaimEvidence(owner, command, request.signal);
      if (request.signal.aborted || !stillOwns(owner, since)) return;
      setFrozen(null);
      setFile(null);
      if (input.current) input.current.value = '';
      setSaved(uploaded.fileName);
      onUploaded();
    } catch (caught) {
      if (request.signal.aborted || !stillOwns(owner, since)) return;
      if (!(caught instanceof EvidenceError)) {
        setProblem('Không đọc được ảnh đã chọn. Vui lòng chọn lại.');
        setFrozen(null);
        return;
      }
      if (caught.kind === 'unauthenticated') {
        onSessionInvalid(caught.correlationId);
        return;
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
      className="space-y-3 border-t border-(--border-subtle) pt-3"
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="w-full min-w-0 space-y-1 sm:w-auto sm:flex-1">
          <span className="block font-semibold">Ảnh đính kèm (PNG, JPEG, WebP)</span>
          <input
            ref={input}
            type="file"
            className="modern-input w-full"
            aria-describedby={sizeHintId}
            accept={EVIDENCE_FILE_ACCEPT}
            disabled={busy || frozen !== null || locked}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <button type="submit" className="btn-primary" disabled={locked} aria-disabled={busy}>
          {busy ? 'Đang tải ảnh…' : frozen ? 'Gửi lại đúng ảnh này' : 'Tải ảnh lên'}
        </button>
      </div>
      <p id={sizeHintId} className="text-(--text-secondary)">
        Tối đa 10 MB mỗi ảnh.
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
          <p>{FAILED[error.kind]}</p>
          {locked && frozen && <p>Ảnh trước đó có thể đã được lưu. Hãy kiểm tra danh sách tệp.</p>}
          <CorrelationId value={error.correlationId} />
        </div>
      )}
      {saved && (
        <p role="status" className="wrap-break-word text-(--status-ok-text)">
          Đã lưu ảnh <strong>{saved}</strong>.
        </p>
      )}
    </form>
  );
}
