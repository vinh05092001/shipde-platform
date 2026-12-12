'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../catalog/useDialogFocus';
import {
  newRotationKey,
  sendCredentialCommand,
  type CredentialFailure,
  type CredentialOperation,
  type LifecycleResult,
} from './api';
import { FAILURE_TEXT, MAYBE_SAVED, OPERATION_LABEL } from './labels';

interface Props {
  supportShopId?: string;
  operation: CredentialOperation;
  account: { id: string; carrier: string; alias: string };
  token: string | null;
  onCommitted: (result: LifecycleResult, correlationId: string) => void;
  /** `unsure` is true when a sent command may have been committed without acknowledgement. */
  onDismiss: (unsure: boolean) => void;
  /** A definite answer that changes what the list should show (403 lock, 404, state conflict). */
  onRejected: (failure: CredentialFailure) => void;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
}

const REVOKE_UNKNOWN =
  'Chưa xác nhận được kết quả. Thu hồi lại là an toàn: tài khoản đã thu hồi không bị thay đổi thêm.';
const ALERT =
  'p-3 border border-(--status-risk-border) bg-(--status-risk-bg) rounded-lg text-sm space-y-1';

/** FEAT-CAR-05 Slice B: confirm a credential rotation or revocation for one account (D15). */
export function CredentialDialog(props: Props) {
  const { operation, account, token, onCommitted, onDismiss, onRejected } = props;
  const rotate = operation === 'rotate';
  // The new token lives only in this component; it leaves the field once the command is sent.
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ kind: CredentialFailure; id: string | null } | null>(
    null
  );
  // D5: kept in memory only while the outcome is unknown, so a retry replays the exact command.
  const [frozen, setFrozen] = useState<{ key: string; credential: string } | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const dismiss = () => onDismiss(sending || uncertain);
  const dialogRef = useDialogFocus(true, dismiss);
  const replaying = rotate && frozen !== null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending) return;
    let command = frozen;
    if (rotate && !command) {
      if (!draft.trim() || draft.length > 4096) {
        setFieldError(true);
        document.getElementById('credential-token')?.focus();
        return;
      }
      command = { key: newRotationKey(), credential: draft };
    }
    if (!rotate && !acknowledged) return;
    setFrozen(command);
    setDraft('');
    setFieldError(false);
    setSending(true);
    const result = await sendCredentialCommand(
      token,
      account.id,
      command ? { operation: 'rotate', ...command } : { operation: 'revoke' },
      undefined,
      props.supportShopId
    );
    if (!alive.current) return;
    setSending(false);
    if (result.ok) return onCommitted(result.result, result.correlationId);
    if (result.failure === 'unknown') setUncertain(true);
    else setFrozen(null);
    setFailure({ kind: result.failure, id: result.correlationId });
    if (result.failure !== 'unknown') onRejected(result.failure);
  };

  const text = (kind: CredentialFailure) => {
    if (kind === 'unknown') return rotate ? FAILURE_TEXT.unknown : REVOKE_UNKNOWN;
    return uncertain ? `${FAILURE_TEXT[kind]} ${MAYBE_SAVED}` : FAILURE_TEXT[kind];
  };
  const needsSignIn = failure?.kind === 'expired' || failure?.kind === 'fresh_mfa';
  const label = sending
    ? 'Đang gửi…'
    : replaying || (!rotate && failure?.kind === 'unknown')
      ? 'Gửi lại yêu cầu'
      : OPERATION_LABEL[operation];

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="credential-dialog-title"
      aria-describedby="credential-dialog-consequence"
      className="fixed inset-0 z-50 bg-(--text-primary)/50 flex items-center justify-center p-4"
      data-testid={`credential-dialog-${operation}`}
    >
      <form
        noValidate
        onSubmit={submit}
        className="bg-(--bg-card) text-(--text-primary) rounded-xl w-full max-w-lg max-h-full overflow-y-auto border border-(--border-subtle) p-5 space-y-4"
      >
        <h2 id="credential-dialog-title" className="text-base font-bold break-words">
          {OPERATION_LABEL[operation]} · {account.carrier} {account.alias}
        </h2>
        <p id="credential-dialog-consequence" className="text-sm text-(--text-secondary)">
          {rotate
            ? 'Token mới được lưu mã hoá thành phiên bản mới; token cũ bị xoá ngay và không khôi phục được. Tài khoản chuyển sang chờ kiểm tra kết nối.'
            : 'Mọi token đã lưu của tài khoản bị xoá vĩnh viễn và tài khoản không dùng được nữa. Muốn dùng lại hãng này phải kết nối một tài khoản mới.'}
        </p>
        <p className="text-sm text-(--text-muted)">
          {props.supportShopId
            ? 'Cần quyền hỗ trợ chỉnh sửa của cửa hàng và xác thực hai yếu tố gần đây.'
            : 'Cần là chủ cửa hàng và đã xác thực hai yếu tố gần đây. Nếu chưa, bạn sẽ được yêu cầu đăng nhập lại.'}
        </p>
        {rotate && (
          <div className="space-y-1">
            <label htmlFor="credential-token" className="block text-sm font-semibold">
              API token {account.carrier} mới
            </label>
            <input
              id="credential-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              className="modern-input"
              value={draft}
              readOnly={sending || replaying}
              aria-invalid={fieldError}
              aria-describedby={fieldError ? 'credential-token-error' : 'credential-token-hint'}
              onChange={(e) => {
                setDraft(e.target.value);
                setFieldError(false);
              }}
            />
            <p id="credential-token-hint" className="text-sm text-(--text-muted)">
              {replaying
                ? 'Token đã gửi chỉ được giữ trong hộp thoại này để gửi lại đúng yêu cầu; đóng hộp thoại sẽ xoá nó.'
                : 'Token chỉ được gửi tới máy chủ để lưu mã hoá; trình duyệt không lưu lại.'}
            </p>
            {fieldError && (
              <p id="credential-token-error" className="text-sm text-(--status-risk-text)">
                Nhập API token {account.carrier} mới (tối đa 4096 ký tự).
              </p>
            )}
          </div>
        )}
        {!rotate && (
          <label className="flex items-start gap-2 text-sm min-h-10">
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={sending}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            Tôi hiểu thao tác này không hoàn tác được.
          </label>
        )}
        {failure && (
          <div role="alert" className={ALERT}>
            <p className="text-(--status-risk-text)">{text(failure.kind)}</p>
            {failure.id && (
              <p className="text-(--text-secondary)">
                Mã tra cứu: <span className="font-mono">{failure.id}</span>
              </p>
            )}
            {needsSignIn && (
              <Link href="/" className="btn-secondary" onClick={props.onSignIn}>
                {failure.kind === 'fresh_mfa'
                  ? 'Đăng nhập lại với xác thực hai yếu tố'
                  : 'Đăng nhập lại'}
              </Link>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={dismiss}>
            Huỷ
          </button>
          <button
            type="submit"
            className="btn-primary"
            disabled={sending || (!rotate && !acknowledged)}
            aria-busy={sending}
          >
            {label}
          </button>
        </div>
      </form>
    </div>
  );
}
