'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { Upload } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { CarrierAccountPicker } from '@/features/carriers/accounts/CarrierAccountPicker';
import { FAILURE_TEXT, FAILURE_TITLE, FILE_PROBLEM_TEXT, fieldMessages } from './labels';
import { StatementPromotionSection } from './StatementPromotionSection';
import { StatementResult } from './StatementResult';
import { isAccountId, readStatementFile, type ReadFile } from './statement-file';
import type { StatementUploadBody, UploadFailure, UploadResult } from './statement-upload-api';
import { createUploadSession } from './upload-session';
import { StatementValidationPanel } from './ValidationPanel';

/** The failure panel (D33): fixed text per kind, the correlation id, and the one safe action. */
export function UploadFailurePanel({
  failure,
  onRetry,
  onSignIn,
}: {
  failure: UploadFailure;
  onRetry?: () => void;
  onSignIn?: () => void;
}) {
  const lines =
    failure.kind === 'invalid' ? fieldMessages(failure.fields) : [FAILURE_TEXT[failure.kind]];
  return (
    <section
      role="alert"
      data-testid={`upload-${failure.kind}`}
      className="modern-card space-y-2 p-5"
    >
      <h2 className="font-semibold">{FAILURE_TITLE[failure.kind]}</h2>
      {lines.map((line) => (
        <p key={line} className="text-sm">
          {line}
        </p>
      ))}
      <CorrelationId value={failure.correlationId} />
      {failure.kind === 'unknown' && onRetry && (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại cùng tệp
        </button>
      )}
      {failure.kind === 'session' && (
        <Link href="/" className="btn-primary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
    </section>
  );
}

/**
 * SCR-IMPORT-01 carrier statement card, Slice B1 (D29): account id, CSV, upload, A1 answer.
 * Mount with `key={token}` so a new sign-in starts empty.
 */
export function CarrierStatementCard({ token, onSignIn }: { token: string; onSignIn: () => void }) {
  const accountInputId = useId();
  const fileInputId = useId();
  const uploadSession = useRef<ReturnType<typeof createUploadSession> | null>(null);
  useEffect(() => {
    const session = createUploadSession(token);
    uploadSession.current = session;
    return () => {
      session.end();
      uploadSession.current = null;
    };
  }, [token]);
  const [accountId, setAccountId] = useState('');
  const [file, setFile] = useState<ReadFile | null>(null);
  const [sent, setSent] = useState<StatementUploadBody | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [dropped, setDropped] = useState(false);
  const readSeq = useRef(0);
  const accountValid = isAccountId(accountId);
  const ready = accountValid && file?.ok === true && !busy;

  const send = async (body: StatementUploadBody) => {
    const session = uploadSession.current;
    if (session === null) return;
    setBusy(true);
    setSent(body);
    setResult(null);
    setDropped(false);
    const answer = await session.upload(body);
    if (uploadSession.current !== session) return;
    setBusy(false);
    // Card ended or another sign-in: nothing from the answer is shown.
    if (answer === null) setDropped(true);
    else setResult(answer);
  };

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    const mine = ++readSeq.current;
    setResult(null);
    const read = chosen ? await readStatementFile(chosen).catch(() => null) : null;
    if (mine === readSeq.current) setFile(read);
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready || file?.ok !== true) return;
    // Frozen: a retry resends exactly this body, even if the inputs change meanwhile.
    void send(
      Object.freeze({
        carrier_account_id: accountId.trim().toLowerCase(),
        file_name: file.fileName,
        content: file.content,
      })
    );
  };

  return (
    <div className="space-y-4">
      <section aria-labelledby="statement-upload-heading" className="modern-card space-y-3 p-5">
        <h2 id="statement-upload-heading" className="text-base font-semibold">
          Tải lên bảng kê hãng (CSV mẫu v1)
        </h2>
        <p className="text-sm text-(--text-secondary)">
          Tải lên chỉ kiểm tra và lưu bảng kê kèm từng dòng; chưa đưa vào dữ liệu đối soát.
        </p>
        <form onSubmit={onSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="space-y-1 sm:flex-1">
            <label htmlFor={accountInputId} className="block text-sm font-medium">
              Tài khoản hãng
            </label>
            <CarrierAccountPicker
              token={token}
              id={accountInputId}
              value={accountId}
              onChange={setAccountId}
              invalid={accountId !== '' && !accountValid}
              className="modern-input w-full"
            />
          </div>
          <div className="space-y-1 sm:flex-1">
            <label htmlFor={fileInputId} className="block text-sm font-medium">
              Tệp bảng kê
            </label>
            <input
              id={fileInputId}
              type="file"
              accept=".csv,text/csv"
              disabled={busy}
              onChange={(event) => void onFile(event)}
              className="modern-input w-full"
            />
          </div>
          <button type="submit" className="btn-primary" disabled={!ready}>
            <Upload aria-hidden="true" className="h-4 w-4" />
            <span>{busy ? 'Đang tải lên…' : 'Tải lên kiểm tra'}</span>
          </button>
        </form>
        <div aria-live="polite" className="space-y-1 text-sm">
          {accountId !== '' && !accountValid && (
            <p data-testid="account-invalid">Mã tài khoản hãng không đúng định dạng.</p>
          )}
          {file && !file.ok && <p data-testid="file-problem">{FILE_PROBLEM_TEXT[file.problem]}</p>}
          {busy && <p role="status">Đang kiểm tra bảng kê…</p>}
          {dropped && (
            <p data-testid="upload-dropped">
              Phiên đăng nhập đã đổi nên kết quả không được hiển thị. Tải lại trang để xem đúng
              phiên.
            </p>
          )}
        </div>
      </section>
      {result?.ok === true && (
        <StatementResult
          data={result.data}
          duplicate={result.duplicate}
          correlationId={result.correlationId}
        />
      )}
      {result?.ok === true && (
        // FEAT-IMP-04 Slice B3 (D39): promotion action for STAGED, read-only no-write for BLOCKED.
        <StatementPromotionSection
          key={`${result.data.id}:${result.data.revision}`}
          token={token}
          statement={result.data}
          onSignIn={onSignIn}
        />
      )}
      {result?.ok === true && (
        // FEAT-IMP-02 B1 (D13): the A1 report of the import just shown; a new answer remounts it.
        <StatementValidationPanel
          key={result.data.id}
          token={token}
          importId={result.data.id}
          onSignIn={onSignIn}
        />
      )}
      {result?.ok === false && (
        <UploadFailurePanel
          failure={result}
          onRetry={sent && !busy ? () => void send(sent) : undefined}
          onSignIn={onSignIn}
        />
      )}
    </div>
  );
}
