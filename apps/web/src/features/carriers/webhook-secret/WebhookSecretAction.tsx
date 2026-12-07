'use client';

import Link from 'next/link';
import React, { useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { isStoredOwner } from '@/features/claim-policies/session-request';
import { UUID } from './api';
import { blockedAccountReason, canManageWebhookSecret, type WebhookSecretAccount } from './labels';
import { clearPendingRotations } from './pending-rotation';
import type { OwnerAccessStatus } from './useBuiltInShopOwner';
import { WebhookSecretDialog } from './WebhookSecretDialog';

export interface WebhookSecretActionProps {
  account: WebhookSecretAccount;
  token: string | null;
  shopId: string | null;
  /** Live built-in shop OWNER verification status from GET /api/v1/me. */
  ownerStatus: OwnerAccessStatus;
  onRecheckOwner?: () => void;
  /** True once reveal/rotate returned 403 FORBIDDEN for this token; every row stays locked. */
  locked: boolean;
  onForbidden: (token: string | null) => void;
  /** Clears the local session before navigating into the existing sign-in/MFA flow. */
  onSignIn: () => void;
  /** Re-reads the account list after a state conflict or missing account answer. */
  onSettled: () => void;
}

/**
 * FEAT-TRK-01 Slice B (AC-TRK-01-07): row-level "Bí mật webhook" entry point on SCR-CAR-01.
 * Enforces live built-in shop OWNER visibility + account eligibility; secret stays masked until
 * deliberate reveal inside the dialog.
 */
export function WebhookSecretAction(props: WebhookSecretActionProps) {
  // Returning to an earlier account or session must still require opening a fresh dialog.
  return (
    <ScopedWebhookSecretAction
      key={JSON.stringify([
        props.token,
        props.shopId,
        props.account.id,
        props.ownerStatus,
        props.account.status,
        props.account.scope?.shop_id,
      ])}
      {...props}
    />
  );
}

const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)';

function ScopedWebhookSecretAction(props: WebhookSecretActionProps) {
  const {
    account,
    token,
    shopId,
    ownerStatus,
    onRecheckOwner,
    locked,
    onForbidden,
    onSignIn,
    onSettled,
  } = props;
  const [open, setOpen] = useState(false);
  const deniedNotice = useRef<HTMLParagraphElement>(null);

  if (!UUID.test(account.id)) return null;

  const carrier = typeof account.carrier_code === 'string' ? account.carrier_code : '';
  const alias = typeof account.alias === 'string' ? account.alias : '';
  const eligible = Boolean(token) && canManageWebhookSecret(account, shopId);
  const deniedByRole = locked || ownerStatus === 'forbidden' || ownerStatus === 'not_owner';
  // Keep an already-open dialog mounted after a 403 FORBIDDEN so the owner can read the alert
  // and correlation ID before closing; scope/session/account changes still close it immediately.
  const dialogOpen = open && ownerStatus === 'owner' && eligible;
  const signInAgain = () => {
    clearPendingRotations();
    onSignIn();
  };

  return (
    <div
      className="mt-3 space-y-2 border-t border-(--border-subtle) pt-3 text-sm"
      data-testid={`webhook-secret-action-${account.id}`}
    >
      {deniedByRole ? (
        <p
          ref={deniedNotice}
          tabIndex={-1}
          className="text-(--text-muted)"
          data-testid={`webhook-secret-forbidden-${account.id}`}
        >
          Chỉ chủ cửa hàng (vai trò hệ thống OWNER) mới được xem hoặc xoay bí mật webhook.
        </p>
      ) : ownerStatus === 'expired' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-(--text-secondary)">
            Phiên đăng nhập đã hết hạn nên chưa thể quản lý bí mật webhook.
          </p>
          <Link
            href="/"
            className={`btn-secondary ${FOCUS_RING}`}
            onClick={() => {
              if (token && shopId && isStoredOwner({ token, merchantId: shopId })) signInAgain();
            }}
          >
            Đăng nhập lại
          </Link>
        </div>
      ) : ownerStatus === 'loading' ? (
        <p className="text-(--text-muted)" data-testid={`webhook-secret-checking-${account.id}`}>
          Đang kiểm tra quyền quản lý bí mật webhook…
        </p>
      ) : ownerStatus === 'unverified' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-(--text-muted)">
            Chưa xác minh được quyền chủ cửa hàng cho bí mật webhook.
          </p>
          {onRecheckOwner && (
            <button
              type="button"
              className={`btn-secondary ${FOCUS_RING}`}
              aria-label={`Kiểm tra lại quyền webhook — ${carrier} ${alias}`.trim()}
              onClick={onRecheckOwner}
            >
              Kiểm tra lại quyền webhook
            </button>
          )}
        </div>
      ) : !eligible ? (
        <p className="text-(--text-muted)" data-testid={`webhook-secret-blocked-${account.id}`}>
          {blockedAccountReason(account.status)}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`btn-secondary ${FOCUS_RING}`}
            aria-haspopup="dialog"
            aria-label={`Quản lý bí mật webhook — ${carrier} ${alias}`.trim()}
            data-testid={`webhook-secret-open-${account.id}`}
            onClick={() => setOpen(true)}
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            <span>Bí mật webhook</span>
          </button>
        </div>
      )}

      {dialogOpen && (
        <WebhookSecretDialog
          account={{ id: account.id, carrier, alias }}
          token={token}
          shopId={shopId}
          onDismiss={() => {
            setOpen(false);
            if (deniedNotice.current) requestAnimationFrame(() => deniedNotice.current?.focus());
          }}
          onForbidden={onForbidden}
          onAccountChanged={onSettled}
          onSignIn={signInAgain}
        />
      )}
    </div>
  );
}
