'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { sessionFetch } from '@/lib/session-transport';
import {
  type CarrierAccountSummary,
  headers,
  isAccount,
  isObject,
  supportAccountsUrl,
} from './api';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { ConnectResultNotice } from './ConnectResultNotice';
import type { ConnectReceipt } from './connect-result';
import { resultText } from '../credential/labels';
import { CredentialAction } from '../credential/CredentialAction';
import { ConnectAccountDialog } from './ConnectAccountDialog';
import { statusLabel } from './form';
import { isDateTime } from '../connection-test/api';
import { SupportGrantNotice, type SupportGrantContext } from './SupportGrantNotice';

type Load =
  | { kind: 'loading' | 'denied' | 'failed' }
  | { kind: 'ready'; accounts: CarrierAccountSummary[]; grant: SupportGrantContext };

export function SupportCarrierAccounts({
  id,
  token,
  logout,
}: {
  id: string;
  token: string;
  logout: () => void;
}) {
  const [state, setState] = useState<Load>({ kind: 'loading' });
  const expiresAt = state.kind === 'ready' ? state.grant.expiresAt : null;
  const [revision, reload] = useState(0);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const base = supportAccountsUrl(id);
  const [receipt, setReceipt] = useState<ConnectReceipt | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const refresh = useCallback(() => reload((r) => r + 1), []);
  const deny = useCallback(() => {
    setOpen(false);
    setReceipt(null);
    setNotice('');
    setState({ kind: 'denied' });
  }, []);
  const denyResult = useCallback(() => {
    listRequest.current?.abort();
    deny();
  }, [deny]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => {
      setOpen(false);
      refresh();
    }, Date.parse(expiresAt) - Date.now());
    return () => window.clearTimeout(timer);
  }, [expiresAt, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    listRequest.current = controller;
    async function load() {
      setState({ kind: 'loading' });
      try {
        const res = await sessionFetch(`${base}?page=${page}&page_size=50`, {
          headers: headers(token),
          signal: controller.signal,
          cache: 'no-store',
        });
        if (controller.signal.aborted) return;
        if ([401, 403].includes(res.status)) return deny();
        const body: unknown = await res.json();
        if (controller.signal.aborted) return;
        if (
          !res.ok ||
          !isObject(body) ||
          !isObject(body.meta) ||
          !Array.isArray(body.data) ||
          !body.data.every(isAccount) ||
          typeof body.meta.can_write !== 'boolean' ||
          typeof body.meta.shop_name !== 'string' ||
          !isDateTime(body.meta.grant_expires_at)
        ) {
          setState({ kind: 'failed' });
          return;
        }
        const { shop_name, grant_expires_at, can_write } = body.meta;
        if (Date.parse(grant_expires_at) <= Date.now()) return deny();
        const shopName = shop_name.trim();
        setState({
          kind: 'ready',
          accounts: body.data,
          grant: {
            shopName:
              shopName && !shopName.toLowerCase().includes(id.toLowerCase())
                ? shopName
                : 'được hỗ trợ',
            canWrite: can_write,
            expiresAt: grant_expires_at,
          },
        });
      } catch {
        if (!controller.signal.aborted) setState({ kind: 'failed' });
      } finally {
        if (listRequest.current === controller) listRequest.current = null;
      }
    }
    void load();
    return () => controller.abort();
  }, [base, deny, id, page, revision, token]);

  async function check(account: CarrierAccountSummary) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await sessionFetch(`${base}/${encodeURIComponent(account.id)}/test`, {
        method: 'GET',
        headers: headers(token),
        cache: 'no-store',
      });
      if ([401, 403].includes(res.status)) {
        refresh();
        setNotice('Không còn quyền kiểm tra tài khoản này.');
        return;
      }
      const body: unknown = await res.json();
      if (!res.ok || !isObject(body) || !isObject(body.data)) throw new Error();
      const { status, error_code } = body.data;
      setNotice(
        status === 'SUCCEEDED' && error_code === null
          ? 'Kiểm tra kết nối thành công.'
          : error_code === 'CARRIER_AUTH_REQUIRED'
            ? 'Hãng không chấp nhận API token.'
            : error_code === 'CARRIER_SHOP_NOT_GRANTED'
              ? 'API token không truy cập được mã cửa hàng.'
              : 'Chưa xác minh được kết nối. Vui lòng thử lại sau.'
      );
    } catch {
      setNotice('Chưa kiểm tra được kết nối. Vui lòng thử lại sau.');
    } finally {
      setBusy(false);
    }
  }

  const connectAction = state.kind === 'ready' && state.grant.canWrite && (
    <Button type="button" className="min-h-11" onClick={() => setOpen(true)}>
      Kết nối tài khoản hãng
    </Button>
  );

  return (
    <main className="console-page console-stack mx-auto w-full max-w-4xl px-4 py-6">
      <h1 className="text-xl font-semibold">Kết nối hãng thay shop</h1>
      {state.kind === 'ready' && <SupportGrantNotice grant={state.grant} />}
      <p className="text-sm text-(--text-secondary)">
        Chủ cửa hàng cấp quyền Kết nối hãng vận chuyển trong Cài đặt → Quyền truy cập hỗ trợ.
      </p>
      {receipt && state.kind !== 'denied' && (
        <ConnectResultNotice
          receipt={receipt}
          supportShopId={id}
          token={token}
          onSettled={refresh}
          onForbidden={denyResult}
          onSignIn={logout}
        />
      )}
      <SectionCard
        title="Tài khoản hãng của cửa hàng"
        actions={
          <Button type="button" variant="ghost" className="min-h-11" onClick={refresh}>
            Tải lại
          </Button>
        }
      >
        <div className="space-y-4">
          {state.kind !== 'denied' && (
            <p aria-live="polite" className={notice ? undefined : 'sr-only'}>
              {notice}
            </p>
          )}
          {state.kind === 'loading' && <p role="status">Đang tải tài khoản…</p>}
          {state.kind === 'denied' && (
            <p role="alert">Cửa hàng chưa cấp quyền hỗ trợ hoặc quyền đã hết hạn.</p>
          )}
          {state.kind === 'failed' && <p role="alert">Chưa tải được tài khoản hãng.</p>}
          {state.kind === 'ready' && (
            <>
              {state.accounts.length ? (
                <>
                  {connectAction}
                  <ul className="space-y-2">
                    {state.accounts.map((account) => (
                      <li
                        key={account.id}
                        className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
                      >
                        <span>
                          {account.alias} · {statusLabel(account.status)}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          className="min-h-11"
                          disabled={busy}
                          onClick={() => void check(account)}
                          aria-label={`Kiểm tra kết nối ${account.alias}`}
                        >
                          Kiểm tra kết nối
                        </Button>
                        {state.grant.canWrite && (
                          <CredentialAction
                            account={account}
                            token={token}
                            supportShopId={id}
                            locked={false}
                            onForbidden={refresh}
                            onCommitted={(result) => setNotice(resultText(result))}
                            onSettled={refresh}
                            onSignIn={logout}
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <EmptyState
                  variant="plain"
                  title={page === 1 ? 'Chưa có tài khoản hãng' : 'Trang này chưa có tài khoản hãng'}
                  description={
                    page > 1
                      ? 'Quay lại trang trước để xem các tài khoản đã kết nối.'
                      : state.grant.canWrite
                        ? 'Kết nối tài khoản hãng để ShipDe kiểm tra và theo dõi vận đơn của cửa hàng.'
                        : 'Khi có tài khoản, bạn có thể xem và kiểm tra kết nối.'
                  }
                  action={page === 1 ? connectAction : undefined}
                />
              )}
              {page > 1 && (
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11"
                  onClick={() => setPage(page - 1)}
                >
                  Trang trước
                </Button>
              )}
              {state.accounts.length === 50 && (
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11"
                  onClick={() => setPage(page + 1)}
                >
                  Trang sau
                </Button>
              )}
              {open && state.grant.canWrite && (
                <ConnectAccountDialog
                  shopId={id}
                  shopName={state.grant.shopName}
                  token={token}
                  support={state.grant}
                  onAccepted={(result) => {
                    setOpen(false);
                    setReceipt(result);
                    setNotice('');
                    refresh();
                  }}
                  onDismiss={(unsure) => {
                    setOpen(false);
                    if (unsure) refresh();
                  }}
                  onOrphanSettled={refresh}
                  onOpenCatalog={() => setOpen(false)}
                  onSignIn={logout}
                />
              )}
            </>
          )}
        </div>
      </SectionCard>
    </main>
  );
}
