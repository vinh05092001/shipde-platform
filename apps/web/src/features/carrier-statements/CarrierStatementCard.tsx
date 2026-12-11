'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import type { CarrierStatementImport } from '@shipde/contracts';
import { Paperclip, Upload } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  CarrierAccountField,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import { FAILURE_TEXT, FAILURE_TITLE, FILE_PROBLEM_TEXT, fieldMessages } from './labels';
import { StatementPromotionView } from './StatementPromotionSection';
import { StatementResult } from './StatementResult';
import { isAccountId, readStatementFile, type ReadFile } from './statement-file';
import type { StatementUploadBody, UploadFailure, UploadResult } from './statement-upload-api';
import { statementAccountLabel } from './statement-display';
import { createUploadSession } from './upload-session';
import { StatementValidationPanel } from './ValidationPanel';
import { useStatementPromotion } from './useStatementPromotion';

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
    <EmptyState
      kind={failure.kind === 'forbidden' ? 'forbidden' : 'error'}
      testId={`upload-${failure.kind}`}
      title={FAILURE_TITLE[failure.kind]}
      description={lines.join(' ')}
      details={failure.correlationId && <CorrelationId disclosure value={failure.correlationId} />}
    >
      {failure.kind === 'unknown' && onRetry && (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại cùng tệp
        </button>
      )}
      {failure.kind === 'session' && (
        <Link href="/" className="btn-secondary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
    </EmptyState>
  );
}

/**
 * SCR-IMPORT-01 carrier statement card, Slice B1 (D29): account id, CSV, upload, A1 answer.
 * Mount with `key={token}` so a new sign-in starts empty.
 */
export function CarrierStatementCard({ token, onSignIn }: { token: string; onSignIn: () => void }) {
  const accounts = useCarrierAccountOptions(token);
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
  const [chosenName, setChosenName] = useState('');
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
    setChosenName(chosen?.name ?? '');
    setFile(null);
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
    <div id="statement-upload" className="space-y-4">
      <SectionCard
        title="Tải lên bảng kê hãng (CSV mẫu v1)"
        description="Chọn tài khoản hãng và tệp CSV để kiểm tra trước khi chuyển sang đối soát."
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 space-y-1 sm:flex-1">
            <label htmlFor={accountInputId} className="block text-sm font-medium">
              Tài khoản hãng
            </label>
            <CarrierAccountField
              discloseReference
              state={accounts}
              id={accountInputId}
              value={accountId}
              onChange={setAccountId}
              invalid={accountId !== '' && !accountValid}
              className="modern-input w-full"
            />
          </div>
          <div className="min-w-0 space-y-1 sm:flex-1">
            <span className="block text-sm font-medium">Tệp bảng kê</span>
            <div className="flex min-w-0 items-center gap-2">
              <input
                id={fileInputId}
                type="file"
                accept=".csv,text/csv"
                aria-label="Tệp bảng kê"
                disabled={busy}
                onChange={(event) => void onFile(event)}
                className="peer sr-only"
              />
              <label
                htmlFor={fileInputId}
                className="btn-secondary shrink-0 cursor-pointer peer-focus-visible:outline-2 peer-disabled:opacity-60"
              >
                <Paperclip aria-hidden="true" size={16} /> Chọn tệp CSV
              </label>
              <span className="truncate text-sm text-(--text-secondary)" title={chosenName}>
                {chosenName || 'Chưa chọn tệp'}
              </span>
            </div>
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
      </SectionCard>
      {result?.ok === true && (
        <StatementResult
          data={result.data}
          duplicate={result.duplicate}
          correlationId={result.correlationId}
        />
      )}
      {result?.ok === true && (
        <UploadedStatementChecks
          key={`${result.data.id}:${result.data.revision}`}
          token={token}
          statement={result.data}
          accountLabel={statementAccountLabel(accounts, result.data.carrier_account_id)}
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

/** One session and import revision own both the promotion action and its validation copy. */
function UploadedStatementChecks({
  token,
  statement,
  accountLabel,
  onSignIn,
}: {
  token: string;
  statement: CarrierStatementImport;
  accountLabel?: string;
  onSignIn: () => void;
}) {
  const promo = useStatementPromotion(token, statement);
  const receipt =
    !promo.submitting && promo.promotionOutcome?.kind === 'promoted'
      ? promo.promotionOutcome.data
      : undefined;

  return (
    <>
      <StatementPromotionView
        statement={statement}
        accountLabel={accountLabel}
        onSignIn={onSignIn}
        promo={promo}
      />
      <StatementValidationPanel
        token={token}
        importId={statement.id}
        onSignIn={onSignIn}
        promotionReceipt={receipt}
      />
    </>
  );
}
