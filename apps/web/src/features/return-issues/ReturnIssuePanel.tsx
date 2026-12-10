'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
  TechnicalDetails,
} from '@/components/notifications/StatePanels';
import { loadUploadAccess, type UploadAccess } from '@/features/return-evidence/evidence-api';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { ISSUE_TYPES, isUuid, type IssueError, type IssueType } from './issue-cases-api';
import { isWaybillInput } from './return-lookup-api';
import { bytes, CONFLICT_TEXT, DISCREPANCY_LABEL, FAILURE_TEXT, ISSUE_LABEL, vnd } from './labels';
import { useReturnIssues, type ListState } from './useReturnIssues';

const ACCESS_TEXT = 'Mở trường hợp hàng hoàn cần quyền nhận hàng hoàn hoặc cấu hình cửa hàng.';

function ErrorNote({ error, testId }: { error: IssueError; testId: string }) {
  const text = error.code ? CONFLICT_TEXT[error.code] : FAILURE_TEXT[error.kind];
  return (
    <div
      role="alert"
      data-testid={testId}
      className="space-y-1 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-(--status-risk-text)"
    >
      <p>{text}</p>
      <CorrelationId value={error.correlationId} />
    </div>
  );
}

/** B2 (D20): which return the waybill found, and whether a case can open on it yet. */
function FoundNote({ view }: { view: ListState }) {
  const { found } = view;
  if (!found || view.loading) return null;
  return (
    <div data-testid="issue-found" className="space-y-1">
      <p className="text-(--text-secondary)">
        Vận đơn <code className="font-mono break-all">{found.waybill}</code>
      </p>
      <TechnicalDetails>
        Mã hồ sơ: <code className="font-mono">{view.returnId}</code>
      </TechnicalDetails>
      {!found.received && (
        <p role="status" data-testid="issue-not-received" className="text-(--status-warn-text)">
          Hàng hoàn này chưa được xác nhận nhận về kho. Xác nhận nhận hàng trước khi mở trường hợp.
        </p>
      )}
    </div>
  );
}

function CaseList({ view, onRetry }: { view: ListState; onRetry: () => void }) {
  if (view.loading)
    return <LoadingPanel label={view.returnId ? 'Đang tải các trường hợp' : 'Đang tìm vận đơn'} />;
  if (view.error?.kind === 'forbidden') {
    const { correlationId } = view.error;
    const message = FAILURE_TEXT.forbidden;
    return (
      <ForbiddenPanel
        message={message}
        correlationId={correlationId}
        links={[]}
        onRetry={onRetry}
      />
    );
  }
  if (view.error) {
    return (
      <div className="space-y-2">
        <ErrorNote error={view.error} testId="issue-list-error" />
        {view.error.kind === 'unavailable' && (
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Tải lại
          </button>
        )}
      </div>
    );
  }
  const cases = view.list?.cases ?? [];
  if (cases.length === 0) {
    return (
      <p data-testid="issue-empty" className="text-(--text-secondary)">
        Hồ sơ này chưa có trường hợp nào.
      </p>
    );
  }
  return (
    <ul data-testid="issue-cases" className="space-y-3">
      {cases.map((item) => (
        <li key={item.id} className="space-y-1 rounded-lg border border-(--border-subtle) p-3">
          <p className="font-semibold">
            {ISSUE_LABEL[item.issue_type]} · vận đơn{' '}
            <code className="font-mono break-all">{item.waybill}</code>
          </p>
          <p className="text-(--text-secondary)">
            Mở lúc {formatVietnamTime(item.opened_at)} · Chênh lệch{' '}
            {DISCREPANCY_LABEL[item.discrepancy.status]},{' '}
            <span className="tabular-nums">{vnd(item.discrepancy.amount)}</span>
          </p>
          <p>Bằng chứng trong phạm vi của bạn: {item.evidence.length} ảnh</p>
          <TechnicalDetails>
            <p>
              Mã trường hợp: <code className="font-mono">{item.id}</code>
            </p>
            {item.evidence.length > 0 && (
              <ul className="space-y-1 pl-4 text-(--text-secondary)">
                {item.evidence.map((file) => (
                  <li key={file.id} className="break-all">
                    {file.mime_type}, <span className="tabular-nums">{bytes(file.file_size)}</span>,{' '}
                    {file.status === 'ACTIVE' ? (
                      'Đang lưu'
                    ) : (
                      <code className="font-mono">{file.status}</code>
                    )}
                    , tải lúc {formatVietnamTime(file.uploaded_at)} · SHA-256{' '}
                    <code className="font-mono">{file.checksum_sha256}</code>
                  </li>
                ))}
              </ul>
            )}
          </TechnicalDetails>
        </li>
      ))}
    </ul>
  );
}

function IssueStep({ token, onSessionEnded }: { token: string; onSessionEnded: () => void }) {
  const { view, open, load, find, submit, resend, dismiss } = useReturnIssues(
    token,
    onSessionEnded
  );
  const [returnId, setReturnId] = useState('');
  const [issueType, setIssueType] = useState<IssueType>('DAMAGED');
  const [invalid, setInvalid] = useState(false);
  const pending = useRef<string | null>(null);
  const listLoading = !!view?.loading;
  useEffect(() => {
    if (!listLoading) pending.current = null;
  }, [listLoading]);
  const frozen = open.command;
  const loaded = view && !view.loading && view.list ? view.returnId : null;

  const onLoad = (event: React.FormEvent) => {
    event.preventDefault();
    const value = returnId.trim();
    // A read for this same value is still in flight: a repeated submit sends no second GET.
    if (value !== '' && pending.current === value) return;
    // D12, D20: a UUID loads that return; a waybill is looked up first; anything else is never sent.
    const waybill = !isUuid(value) && isWaybillInput(value);
    setInvalid(!isUuid(value) && !waybill);
    if (isUuid(value) || waybill) pending.current = value;
    if (isUuid(value)) load(value);
    else if (waybill) find(value);
  };
  const retry = () => {
    if (!view) return;
    if (view.returnId) load(view.returnId, view.found);
    else if (view.waybill) find(view.waybill);
  };
  const onOpen = () => {
    if (open.sending) return;
    if (frozen) return resend();
    if (loaded) submit({ returnId: loaded, issueType });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={onLoad} noValidate className="flex flex-wrap items-end gap-3">
        <label className="block flex-1 space-y-1">
          <span className="font-semibold">Mã vận đơn hoặc mã hồ sơ hàng hoàn</span>
          <input
            className="modern-input w-full font-mono"
            data-testid="issue-return-id"
            value={returnId}
            onChange={(event) => setReturnId(event.target.value)}
          />
        </label>
        <button type="submit" className="btn-secondary" data-testid="issue-load">
          Xem trường hợp
        </button>
      </form>
      {invalid && (
        <p role="alert" className="text-(--status-risk-text)">
          Nhập mã vận đơn (không có khoảng trắng, tối đa 128 ký tự) hoặc mã hồ sơ hợp lệ. Chưa gửi
          yêu cầu nào.
        </p>
      )}
      {view && <FoundNote view={view} />}
      {view && <CaseList view={view} onRetry={retry} />}
      {(loaded || frozen) && (
        <fieldset className="space-y-2" disabled={open.sending || !!frozen}>
          <legend className="font-semibold">Mở trường hợp cho hồ sơ này</legend>
          <div className="flex flex-wrap gap-4">
            {ISSUE_TYPES.map((type) => (
              <label key={type} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="issue-type"
                  value={type}
                  checked={(frozen?.issueType ?? issueType) === type}
                  onChange={() => setIssueType(type)}
                />
                {ISSUE_LABEL[type]}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {open.uncertain && !open.sending && frozen && (
        <div
          role="alert"
          data-testid="issue-uncertain"
          className="space-y-1 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3"
        >
          <p className="font-semibold">Chưa rõ trường hợp đã được mở hay chưa</p>
          <p>
            {open.error ? FAILURE_TEXT[open.error.kind] : ''} Gửi lại yêu cầu “
            {ISSUE_LABEL[frozen.issueType]}” để kiểm tra kết quả. Nếu đã mở, hệ thống trả lại trường
            hợp đã lưu.
          </p>
          <TechnicalDetails>
            <p>
              Mã hồ sơ của yêu cầu: <code className="font-mono">{frozen.returnId}</code>
            </p>
            {open.error?.correlationId && (
              <p>
                Mã tra cứu: <code className="font-mono">{open.error.correlationId}</code>
              </p>
            )}
          </TechnicalDetails>
        </div>
      )}
      {open.error && !open.uncertain && <ErrorNote error={open.error} testId="issue-open-error" />}
      {(loaded || frozen) && (
        <div className="flex justify-end">
          <button
            type="button"
            className="btn-primary"
            data-testid="issue-open"
            aria-disabled={open.sending}
            onClick={onOpen}
          >
            {open.sending ? 'Đang gửi…' : frozen ? 'Gửi lại đúng yêu cầu này' : 'Mở trường hợp'}
          </button>
        </div>
      )}
      {open.done && (
        <div
          role="status"
          data-testid="issue-done"
          className="space-y-1 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text)"
        >
          <p>
            {open.done.created
              ? `Đã mở trường hợp "${ISSUE_LABEL[open.done.issueType]}" và một chênh lệch cho hồ sơ này.`
              : `Trường hợp "${ISSUE_LABEL[open.done.issueType]}" đã có từ trước; không mở thêm chênh lệch.`}
          </p>
          <CorrelationId value={open.done.correlationId} />
          <button type="button" className="btn-secondary" onClick={dismiss}>
            Đã hiểu
          </button>
        </div>
      )}
    </div>
  );
}

/** SCR-RET-01 issue step (FEAT-RET-06 Slice B): view and open a return's issue cases. */
export function ReturnIssuePanel() {
  const { user, token, logout, isHydrating } = useAuth();
  // logout is a new function on every render; read it through a ref so effects do not refire.
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  });
  const onSessionEnded = useCallback(() => signOut.current(), []);
  const [access, setAccess] = useState<{ token: string; value: UploadAccess } | null>(null);
  const [check, setCheck] = useState(0);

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

  // Signed out, the console route shows the sign-in view.
  if (isHydrating || !token || !user) return null;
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
        title="Không kiểm tra được quyền mở trường hợp hàng hoàn"
        error={{
          message: 'Kiểm tra kết nối rồi thử lại. Chưa có thay đổi nào.',
          correlationId: null,
        }}
        onRetry={() => setCheck((n) => n + 1)}
      />
    );
  }
  return (
    <section data-testid="issue-panel" className="modern-card space-y-4 p-4 text-sm">
      <header>
        <h2 className="text-base font-semibold">Hoàn thiếu hoặc hỏng</h2>
        <p className="text-meta text-(--text-secondary)">
          Tra cứu kiện hoàn để xem hoặc ghi nhận chênh lệch.
        </p>
      </header>
      <IssueStep key={token} token={token} onSessionEnded={onSessionEnded} />
    </section>
  );
}
