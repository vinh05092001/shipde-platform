'use client';

import React, { useState } from 'react';
import {
  UUID,
  type CredentialFailure,
  type CredentialOperation,
  type LifecycleResult,
} from './api';
import { CredentialDialog } from './CredentialDialog';
import {
  OPERATION_LABEL,
  canRevoke,
  canRotate,
  resultText,
  type CredentialAccount,
} from './labels';

interface Props {
  account: CredentialAccount;
  supportShopId?: string;
  token: string | null;
  /** True once either command answered 403 FORBIDDEN for this token; every row then stays locked. */
  locked: boolean;
  onForbidden: (token: string | null) => void;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
  /** Re-reads the account list without unmounting the rows, so the new state shows. */
  onSettled: () => void;
  onCommitted?: (result: LifecycleResult) => void;
}

/** FEAT-CAR-05 Slice B: "Đổi token" and "Thu hồi" for one SCR-CAR-01 account row (D15). */
export function CredentialAction(props: Props) {
  const { account, token, locked, onForbidden, onSignIn, onSettled } = props;
  const [open, setOpen] = useState<CredentialOperation | null>(null);
  const [done, setDone] = useState<{ result: LifecycleResult; correlationId: string } | null>(null);
  if (!UUID.test(account.id)) return null;
  const carrier = typeof account.carrier_code === 'string' ? account.carrier_code : '';
  const alias = typeof account.alias === 'string' ? account.alias : '';
  const operations = (['rotate', 'revoke'] as const).filter((op) =>
    op === 'rotate'
      ? canRotate(account, Boolean(props.supportShopId))
      : !props.supportShopId && canRevoke(account)
  );

  if (props.supportShopId && !operations.length) return null;

  const committed = (result: LifecycleResult, correlationId: string) => {
    setOpen(null);
    setDone({ result, correlationId });
    props.onCommitted?.(result);
    onSettled();
  };
  const rejected = (failure: CredentialFailure) => {
    if (failure === 'forbidden') onForbidden(token);
    if (failure === 'not_found' || failure === 'state_conflict') onSettled();
  };
  const dismissed = (unsure: boolean) => {
    setOpen(null);
    // A command may have been committed without acknowledgement: show what the server holds.
    if (unsure) onSettled();
  };

  return (
    <div
      className="mt-3 space-y-2 border-t border-(--border-subtle) pt-3 text-sm"
      data-testid={`credential-action-${account.id}`}
    >
      {locked ? (
        <p className="text-(--text-muted)">Bạn không có quyền đổi hoặc thu hồi token của hãng.</p>
      ) : operations.length ? (
        <div className="flex flex-wrap gap-2">
          {operations.map((op) => (
            <button
              key={op}
              type="button"
              className="btn-secondary min-h-11"
              aria-label={`${OPERATION_LABEL[op]} — ${carrier} ${alias}`.trim()}
              onClick={() => {
                setDone(null);
                setOpen(op);
              }}
            >
              {OPERATION_LABEL[op]}
            </button>
          ))}
        </div>
      ) : (
        <p className="text-(--text-muted)">
          Token của tài khoản này đã bị thu hồi. Kết nối một tài khoản mới để dùng lại hãng.
        </p>
      )}
      {done && (
        <div
          role="status"
          className="space-y-1 rounded border p-3 border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)"
        >
          <p>{resultText(done.result)}</p>
          <p className="text-(--text-secondary)">
            Mã tra cứu: <span className="font-mono">{done.correlationId}</span>
          </p>
        </div>
      )}
      {open && (
        <CredentialDialog
          supportShopId={props.supportShopId}
          operation={open}
          account={{ id: account.id, carrier, alias }}
          token={token}
          onCommitted={committed}
          onDismiss={dismissed}
          onRejected={rejected}
          onSignIn={onSignIn}
        />
      )}
    </div>
  );
}
