'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionTestAction } from '@/features/carriers/connection-test';
import {
  CredentialAction,
  credentialExpiryLabel,
  credentialStateLabel,
} from '@/features/carriers/credential';
import { FallbackChecklistAction } from '@/features/carriers/fallback';
import { PermissionProfileControl } from '@/features/carriers/permission-profile';
import { useBuiltInShopOwner, WebhookSecretAction } from '@/features/carriers/webhook-secret';
import { AccountHealthCell, AccountHealthNotice, useAccountHealth } from './AccountHealth';
import { ACCOUNT_PAGE_SIZE, type Failure, LAST_ACCOUNT_PAGE, listAccounts } from './api';
import { ConnectAccountDialog } from './ConnectAccountDialog';
import { ENVIRONMENT_LABEL, type ListState, settleList, statusLabel } from './form';
import { useLimitMessage } from '@/features/shop-entitlements/shop-entitlements';
import { LimitNotice } from '@/features/shop-entitlements/LimitNotice';

interface Props {
  /** True while the session is restored; loading waits so the list is fetched once, signed in. */
  hydrating: boolean;
  token: string | null;
  shopId: string | null;
  shopName: string;
  onOpenCatalog: (carrierCode: string) => void;
  /** Codes in the live catalog; a capability link shows only for these (null while unknown). */
  catalogCodes?: readonly string[] | null;
  /** Bumped by the page when a request from a closed dialog settles; the list then reloads. */
  revision: number;
  /** Owned by the page, so it still reaches the mounted panel after a tab switch. */
  onOutcomeSettled: () => void;
  /** Clears the local session before a sign-in link navigates (a revoked session must not stay). */
  onSignIn: () => void;
  /** FEAT-CAR-04 B: true once a connection test answered 403 for this token (owned by the page). */
  testLocked: boolean;
  onTestForbidden: (token: string | null) => void;
  /** FEAT-TRK-01 B: true once reveal/rotate answered 403 FORBIDDEN for this token. */
  webhookSecretLocked?: boolean;
  onWebhookSecretForbidden?: (token: string | null) => void;
}

/** FEAT-CAR-02 Slice B: the SCR-CAR-01 Accounts tab on the A1 list and connect API. */
export function CarrierAccountsPanel(props: Props) {
  const { hydrating, token, shopId, shopName, onOpenCatalog, onSignIn, revision } = props;
  const catalogCodes = props.catalogCodes ?? [];
  const [state, setState] = useState<ListState>({ phase: 'loading' });
  const [page, setPage] = useState(1);
  const [reading, setReading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const request = useRef(0);
  const requestedPage = useRef(1);
  // FEAT-CAR-05 B: the token whose rotate or revoke got 403 FORBIDDEN; every row stays locked.
  const [credentialLockedFor, setCredentialLockedFor] = useState<string | null>();
  // FEAT-TRK-01 B: local fallback lock when CarrierAccountsPanel is mounted standalone.
  const [localWebhookLockedFor, setLocalWebhookLockedFor] = useState<string | null>();

  const read = useCallback(
    async (target: number, silent: boolean) => {
      const id = ++request.current;
      requestedPage.current = target;
      setReading(true);
      // A refresh keeps the current rows (and the Connect button that owns focus) on screen.
      setState((s) => (s.phase === 'ready' ? s : { phase: 'loading' }));
      const result = await listAccounts(token, target);
      // A superseded read cannot vouch for the rows on screen.
      if (id !== request.current) return false;
      setReading(false);
      if (result.ok) setPage(target);
      setState((s) => settleList(s, result, { silent }));
      return result.ok;
    },
    [token]
  );
  const load = useCallback(() => read(requestedPage.current, false), [read]);
  // FEAT-CAR-04 B decision 8: after a connection test a transient failure keeps the old list,
  // so each row keeps its test result and cooldown. FEAT-CAR-03 B reads the outcome (D-B2).
  const refreshSilently = useCallback(() => read(requestedPage.current, true), [read]);
  // FEAT-CAR-07 B: health and last successful call follow each settled list.
  const health = useAccountHealth(token, state.phase === 'ready' ? state.accounts : null);
  // FEAT-TRK-01 B: live built-in shop OWNER verification (GET /api/v1/me) for webhook secret controls.
  const ownerAccess = useBuiltInShopOwner(
    token,
    shopId,
    state.phase === 'ready' && state.accounts.length > 0 && Boolean(token)
  );
  const webhookSecretLocked =
    props.webhookSecretLocked ??
    (localWebhookLockedFor !== undefined && localWebhookLockedFor === token);
  const onWebhookSecretForbidden = props.onWebhookSecretForbidden ?? setLocalWebhookLockedFor;

  useEffect(() => {
    if (!hydrating) load();
  }, [load, hydrating, revision]);

  const accepted = (alias: string) => {
    setDialogOpen(false);
    setNotice(
      `Đã ghi nhận yêu cầu kết nối "${alias}". Tài khoản đang chờ kiểm tra kết nối và chưa được xác minh.`
    );
    load();
  };
  const dismissed = (unsure: boolean) => {
    setDialogOpen(false);
    // A request may have been committed without acknowledgement: show what the server holds.
    if (unsure) load();
  };

  // The list is only readable with the connect permission (D2), so a readable list permits Connect.
  const canConnect = state.phase === 'ready' && Boolean(shopId);
  // FEAT-ADM-06: a reached carrier-account limit disables connecting a new account.
  const limitMsg = useLimitMessage('max_carrier_accounts');
  const canGoBack = page > 1;
  const canGoForward =
    state.phase === 'ready' &&
    page < LAST_ACCOUNT_PAGE &&
    state.accounts.length === ACCOUNT_PAGE_SIZE;
  const changePage = (offset: -1 | 1) => {
    if (reading || (offset === -1 ? !canGoBack : !canGoForward)) return;
    void read(page + offset, false);
  };
  const connectButton = canConnect && (
    <button
      type="button"
      className="btn-primary"
      disabled={!!limitMsg}
      aria-describedby={limitMsg ? 'shop-limit-max_carrier_accounts' : undefined}
      onClick={() => {
        setNotice('');
        setDialogOpen(true);
      }}
    >
      Kết nối tài khoản GHN
    </button>
  );

  return (
    <section
      className="space-y-4"
      data-testid="carrier-accounts-tab"
      aria-labelledby="accounts-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--border-subtle) pb-3">
        <div>
          <h1 id="accounts-title" className="text-base font-bold text-(--text-primary)">
            Tài khoản hãng vận chuyển
          </h1>
          <p className="text-sm text-(--text-muted)">
            Tài khoản của chính cửa hàng, theo phạm vi và môi trường được phép.
          </p>
        </div>
        {connectButton}
      </div>
      {canConnect && <LimitNotice limitKey="max_carrier_accounts" message={limitMsg} />}
      <p role="status" className="text-sm text-(--status-ok-text)" data-testid="accounts-notice">
        {notice}
      </p>
      {state.phase === 'loading' && (
        <p
          role="status"
          aria-busy="true"
          className="text-sm text-(--text-muted)"
          data-testid="accounts-loading"
        >
          Đang tải tài khoản hãng vận chuyển…
        </p>
      )}
      {state.phase === 'failed' && (
        <ListFailure failure={state.failure} onRetry={load} onSignIn={onSignIn} />
      )}
      {canConnect && (
        <details
          aria-label="Kết nối với hãng khác"
          className="rounded-lg border border-(--border-subtle) bg-(--bg-card) p-4"
        >
          <summary className="cursor-pointer font-semibold text-(--text-primary)">
            Kết nối với hãng khác
          </summary>
          <p className="my-3 text-sm text-(--text-muted)">
            Có thể nhập mã vận đơn thủ công và dùng tệp sao kê để đối soát.
          </p>
          <ul className="divide-y divide-(--border-subtle)">
            {[
              {
                code: 'GHTK',
                name: 'GHTK',
                status: 'Chưa hỗ trợ xác minh kết nối GHTK.',
              },
              {
                code: 'VIETTEL_POST',
                name: 'Viettel Post',
                status: 'Cần hãng xác nhận quyền kết nối.',
              },
              {
                code: 'JT',
                name: 'J&T Express',
                status: 'Cần hãng xác nhận quyền kết nối.',
              },
            ].map(({ code, name, status }) => (
              <li key={code} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="text-sm font-semibold text-(--text-primary)">{name}</p>
                  <p className="text-sm text-(--text-muted)">{status}</p>
                </div>
                {catalogCodes.includes(code) && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => onOpenCatalog(code)}
                    aria-label={`Xem khả năng của ${name}`}
                  >
                    Xem khả năng
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {state.phase === 'ready' && (canGoBack || canGoForward) && (
        <nav aria-label="Phân trang tài khoản hãng" className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary aria-disabled:opacity-50"
            aria-disabled={reading || !canGoBack}
            onClick={() => changePage(-1)}
          >
            Trang trước
          </button>
          <button
            type="button"
            className="btn-secondary aria-disabled:opacity-50"
            aria-disabled={reading || !canGoForward}
            onClick={() => changePage(1)}
          >
            Trang sau
          </button>
          <p role="status" className="text-sm text-(--text-muted)">
            {reading ? 'Đang tải danh sách…' : `Trang ${page}`}
          </p>
        </nav>
      )}
      {state.phase === 'ready' && state.accounts.length === 0 && page > 1 && (
        <p role="status" className="py-8 text-center text-sm text-(--text-muted)">
          Không còn tài khoản hãng ở trang này.
        </p>
      )}
      {state.phase === 'ready' && state.accounts.length === 0 && page === 1 && (
        <div className="py-8 text-center space-y-3" data-testid="accounts-empty">
          <p className="text-sm font-semibold text-(--text-primary)">Chưa có tài khoản hãng nào.</p>
          <p className="text-sm text-(--text-muted)">
            Dùng nút “Kết nối tài khoản GHN” để thêm tài khoản của cửa hàng. Tài khoản chỉ dùng được
            cho báo giá và vận đơn sau khi được kiểm tra.
          </p>
        </div>
      )}
      <AccountHealthNotice state={health.state} onRetry={health.retry} onSignIn={onSignIn} />
      {state.phase === 'ready' && state.accounts.length > 0 && (
        <ul
          className="divide-y divide-(--border-subtle) border-y border-(--border-subtle)"
          data-testid="accounts-list"
        >
          {state.accounts.map((acc) => (
            <li key={acc.id} className="py-3" data-testid={`carrier-account-${acc.id}`}>
              <p className="text-sm font-semibold text-(--text-primary) break-words">
                {acc.carrier_code} · {acc.alias}
              </p>
              <dl className="mt-1 grid grid-cols-1 sm:grid-cols-6 gap-x-4 gap-y-1 text-sm text-(--text-secondary)">
                <Item label="Phạm vi">
                  {acc.scope?.warehouse_id ? `Kho ${acc.scope.warehouse_id}` : 'Toàn cửa hàng'}
                </Item>
                <Item label="Quyền">
                  {acc.permission_profile === 'OBSERVE' ? 'Chỉ theo dõi' : 'Thao tác'}
                </Item>
                <Item label="Môi trường">
                  {Object.hasOwn(ENVIRONMENT_LABEL, acc.environment)
                    ? ENVIRONMENT_LABEL[acc.environment]
                    : 'Không xác định'}
                </Item>
                <Item label="Trạng thái">{statusLabel(acc.status)}</Item>
                <Item label="Thông tin xác thực">
                  {credentialStateLabel(acc.status)}
                  {acc.credential_expires_at ? (
                    <time
                      className="block tabular-nums text-(--text-muted)"
                      dateTime={acc.credential_expires_at}
                    >
                      {credentialExpiryLabel(acc.credential_expires_at)}
                    </time>
                  ) : (
                    <span className="block text-(--text-muted)">{credentialExpiryLabel(null)}</span>
                  )}
                </Item>
                <Item label="Bằng chứng">Chưa xác minh</Item>
              </dl>
              <AccountHealthCell account={acc} state={health.state} />
              <ConnectionTestAction
                account={acc}
                token={token}
                locked={props.testLocked}
                onForbidden={props.onTestForbidden}
                onSignIn={onSignIn}
                onSettled={refreshSilently}
              />
              <PermissionProfileControl
                account={acc}
                token={token}
                onSignIn={onSignIn}
                onRefetch={refreshSilently}
              />
              <CredentialAction
                account={acc}
                token={token}
                locked={credentialLockedFor === token}
                onForbidden={setCredentialLockedFor}
                onSignIn={onSignIn}
                onSettled={refreshSilently}
              />
              <WebhookSecretAction
                account={acc}
                token={token}
                shopId={shopId}
                ownerStatus={ownerAccess.status}
                onRecheckOwner={ownerAccess.retry}
                locked={webhookSecretLocked}
                onForbidden={onWebhookSecretForbidden}
                onSignIn={onSignIn}
                onSettled={refreshSilently}
              />
              <FallbackChecklistAction account={acc} token={token} onSignIn={onSignIn} />
            </li>
          ))}
        </ul>
      )}
      {dialogOpen && shopId && (
        <ConnectAccountDialog
          key={`${shopId}:${token ?? ''}`}
          shopId={shopId}
          shopName={shopName}
          token={token}
          onAccepted={accepted}
          onDismiss={dismissed}
          onOrphanSettled={props.onOutcomeSettled}
          onSignIn={onSignIn}
          onOpenCatalog={(unsure) => {
            dismissed(unsure);
            onOpenCatalog('GHN');
          }}
        />
      )}
    </section>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-(--text-muted)">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function ListFailure(props: { failure: Failure; onRetry: () => void; onSignIn: () => void }) {
  const { failure, onRetry, onSignIn } = props;
  const text =
    failure.kind === 'forbidden'
      ? 'Bạn không có quyền xem tài khoản hãng vận chuyển. Liên hệ chủ cửa hàng để được cấp quyền kết nối.'
      : failure.kind === 'expired'
        ? 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để xem tài khoản hãng.'
        : 'Chưa tải được danh sách tài khoản hãng. Dữ liệu không thay đổi; hãy thử lại.';
  return (
    <div
      role="alert"
      className="p-4 border border-(--status-risk-border) bg-(--status-risk-bg) rounded-lg text-sm space-y-2"
      data-testid={`accounts-${failure.kind === 'forbidden' || failure.kind === 'expired' ? failure.kind : 'error'}`}
    >
      <p className="text-(--status-risk-text)">{text}</p>
      {failure.correlationId && (
        <p className="text-(--text-secondary)">
          Mã tra cứu: <span className="font-mono">{failure.correlationId}</span>
        </p>
      )}
      {failure.kind === 'expired' ? (
        <Link href="/" className="btn-secondary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      ) : failure.kind === 'forbidden' ? (
        // QA 09/12 (P3): the denial is reached from the menu too, so the way back is home; the
        // notification center stays one click away for a notification deep link.
        <div className="flex flex-wrap gap-2">
          <Link href="/" className="btn-secondary">
            Về trang chủ
          </Link>
          <Link href="/settings/notifications" className="btn-secondary">
            Mở trang Thông báo
          </Link>
        </div>
      ) : (
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}
