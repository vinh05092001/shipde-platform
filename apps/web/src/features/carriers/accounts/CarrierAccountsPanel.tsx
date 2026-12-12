'use client';

import { CircleAlert, KeyRound, Link2, LoaderCircle, LockKeyhole, Truck } from 'lucide-react';
import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionTestAction } from '@/features/carriers/connection-test';
import { CredentialAction } from '@/features/carriers/credential';
import { FallbackChecklistAction } from '@/features/carriers/fallback';
import { PermissionProfileControl } from '@/features/carriers/permission-profile';
import { useBuiltInShopOwner, WebhookSecretAction } from '@/features/carriers/webhook-secret';
import { AccountHealthMetrics, AccountHealthNotice, useAccountHealth } from './AccountHealth';
import { ACCOUNT_PAGE_SIZE, type Failure, LAST_ACCOUNT_PAGE, listAccounts } from './api';
import { ConnectAccountDialog } from './ConnectAccountDialog';
import { ConnectResultNotice } from './ConnectResultNotice';
import type { ConnectReceipt } from './connect-result';
import { type ListState, settleList } from './form';
import { useLimitMessage } from '@/features/shop-entitlements/shop-entitlements';
import { LimitNotice } from '@/features/shop-entitlements/LimitNotice';

import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { AccountTable } from './AccountTable';
import { CarrierSetup } from './CarrierSetup';
import { TechnicalReference } from './TechnicalReference';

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
  const [receipt, setReceipt] = useState<{
    data: ConnectReceipt;
    token: string | null;
    shopId: string | null;
  } | null>(null);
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

  const accepted = (data: ConnectReceipt) => {
    setDialogOpen(false);
    setReceipt({ data, token, shopId });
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
  const openConnect = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus();
    setReceipt(null);
    setDialogOpen(true);
  };
  const connectButton = canConnect && (
    <button
      type="button"
      className="btn-primary"
      disabled={!!limitMsg}
      aria-describedby={limitMsg ? 'shop-limit-max_carrier_accounts' : undefined}
      onClick={openConnect}
    >
      <Link2 size={16} aria-hidden="true" /> Kết nối tài khoản hãng
    </button>
  );

  return (
    <section
      className="space-y-4"
      data-testid="carrier-accounts-tab"
      aria-label="Tài khoản hãng vận chuyển"
    >
      <PageHeader
        icon={Truck}
        title="Tài khoản hãng vận chuyển"
        description="Quản lý kết nối của cửa hàng theo hãng, phạm vi và môi trường."
        primaryAction={connectButton}
      />
      {canConnect && <LimitNotice limitKey="max_carrier_accounts" message={limitMsg} />}
      {receipt && receipt.token === token && receipt.shopId === shopId ? (
        <ConnectResultNotice
          key={
            receipt.data.method === 'ghn-otp' ? receipt.data.resource_id : receipt.data.command_id
          }
          receipt={receipt.data}
          token={token}
          onSettled={refreshSilently}
          onSignIn={onSignIn}
        />
      ) : (
        <p role="status" className="hidden" data-testid="accounts-notice" />
      )}
      {state.phase === 'loading' && (
        <p
          role="status"
          aria-busy="true"
          className="flex items-center gap-2 text-sm text-(--text-muted)"
          data-testid="accounts-loading"
        >
          <LoaderCircle size={16} aria-hidden="true" /> Đang tải tài khoản hãng vận chuyển…
        </p>
      )}
      {state.phase === 'failed' && (
        <ListFailure failure={state.failure} onRetry={load} onSignIn={onSignIn} />
      )}
      {canConnect && <CarrierSetup codes={catalogCodes} onOpen={onOpenCatalog} />}
      {state.phase === 'ready' && (
        <SectionCard
          className="@container"
          title="Tài khoản của cửa hàng"
          description={
            state.accounts.length
              ? `Trang ${page} · Lọc trong ${state.accounts.length} tài khoản trên trang này.`
              : 'Theo dõi quyền, trạng thái và hạn dùng thông tin xác thực.'
          }
          flush
        >
          <AccountHealthNotice state={health.state} onRetry={health.retry} onSignIn={onSignIn} />
          {state.accounts.length ? (
            <AccountTable
              key={page}
              accounts={state.accounts}
              health={health.state}
              renderControls={(acc) => (
                <>
                  <AccountHealthMetrics account={acc} state={health.state} />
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
                </>
              )}
            />
          ) : page === 1 ? (
            <EmptyState
              testId="accounts-empty"
              variant="plain"
              icon={Truck}
              title="Chưa có tài khoản hãng nào."
              description="Kết nối GHN hoặc GHTK để kiểm tra trước khi dùng tài khoản hãng."
              action={
                canConnect && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={!!limitMsg}
                    aria-describedby={limitMsg ? 'shop-limit-max_carrier_accounts' : undefined}
                    onClick={openConnect}
                  >
                    Thêm tài khoản đầu tiên
                  </button>
                )
              }
            />
          ) : (
            <EmptyState
              variant="plain"
              icon={Truck}
              title="Không còn tài khoản hãng ở trang này."
              description="Quay lại trang trước để xem các tài khoản của cửa hàng."
            />
          )}
          {(canGoBack || canGoForward) && (
            <nav
              aria-label="Phân trang tài khoản hãng"
              className="flex flex-wrap items-center gap-2 border-t border-(--border-subtle) px-4 py-2"
            >
              <button
                type="button"
                className="btn-secondary aria-disabled:cursor-not-allowed aria-disabled:text-(--text-muted) aria-disabled:bg-(--bg-subtle)"
                aria-disabled={reading || !canGoBack}
                onClick={() => changePage(-1)}
              >
                Trang trước
              </button>
              <button
                type="button"
                className="btn-secondary aria-disabled:cursor-not-allowed aria-disabled:text-(--text-muted) aria-disabled:bg-(--bg-subtle)"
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
        </SectionCard>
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
          onOpenCatalog={(carrier, unsure) => {
            dismissed(unsure);
            onOpenCatalog(carrier);
          }}
        />
      )}
    </section>
  );
}

function ListFailure(props: { failure: Failure; onRetry: () => void; onSignIn: () => void }) {
  const { failure, onRetry, onSignIn } = props;
  const forbidden = failure.kind === 'forbidden';
  const expired = failure.kind === 'expired';
  return (
    <div role="alert" data-testid={`accounts-${forbidden || expired ? failure.kind : 'error'}`}>
      <EmptyState
        icon={expired ? KeyRound : forbidden ? LockKeyhole : CircleAlert}
        title={
          expired
            ? 'Phiên đăng nhập đã hết hạn'
            : forbidden
              ? 'Bạn không có quyền xem tài khoản hãng'
              : 'Chưa tải được danh sách tài khoản hãng'
        }
        description={
          expired
            ? 'Đăng nhập lại để xem tài khoản hãng của cửa hàng.'
            : forbidden
              ? 'Liên hệ chủ cửa hàng để được cấp quyền kết nối.'
              : 'Hãy thử tải lại danh sách tài khoản của cửa hàng.'
        }
        action={
          failure.kind === 'expired' ? (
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
          )
        }
      >
        <TechnicalReference key={failure.correlationId} id={failure.correlationId} />
      </EmptyState>
    </div>
  );
}
