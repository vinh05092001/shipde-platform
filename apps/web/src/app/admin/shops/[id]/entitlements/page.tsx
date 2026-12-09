'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, ChartNoAxesColumn, Loader2, Lock, LockOpen, RefreshCw } from 'lucide-react';
import type { ShopEntitlementCommand, ShopEntitlementResponse } from '@shipde/contracts';
import { Skeleton } from '@/components/ui/Skeleton';
import { EASE_OUT, MOTION } from '@/components/ui/motion';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';

/** A refusal the operator can act on; anything else is an unknown outcome. */
class DecisionError extends Error {}

type Access = ShopEntitlementResponse['data'];
type Reason = ShopEntitlementCommand['reason'];
const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const DENIED = 'Không có quyền quản lý.';

export default function EntitlementsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { token, user, isHydrating, logout } = useAuth();
  const current = useStoredToken();
  if (isHydrating) return <main aria-busy="true" className="min-h-48" />;
  if (!token || current !== token || String(user?.role) !== 'PLATFORM_ADMIN')
    return (
      <main role="alert" className="p-6">
        {DENIED}
      </main>
    );
  // A new session or shop remounts the control, so no earlier answer can leak into it.
  return <Control key={token + id} id={id} token={token} logout={logout} />;
}

function isAccess(data: Access | undefined, id: string): data is Access {
  return (
    !!data &&
    data.merchant_id === id &&
    typeof data.shop_name === 'string' &&
    data.capability_id === 'CARRIER_PERFORMANCE_READ' &&
    typeof data.enabled === 'boolean' &&
    Number.isSafeInteger(data.version) &&
    (data.source === 'default'
      ? data.version === 0 && data.enabled
      : data.source === 'explicit' && data.version > 0)
  );
}

async function refusal(res: Response): Promise<DecisionError | null> {
  const code = res.status === 403 ? (await res.json().catch(() => null))?.error?.code : undefined;
  if (res.status === 403)
    return new DecisionError(code === 'SHOP_INACTIVE' ? 'Cửa hàng đang tạm dừng.' : DENIED);
  if (res.status === 404) return new DecisionError('Không tìm thấy cửa hàng.');
  if (res.status === 409) return new DecisionError('Quyền vừa đổi. Tải lại rồi chọn lại.');
  if (res.status === 400) return new DecisionError('Chưa lưu. Kiểm tra lý do.');
  return null;
}

function Control({ id, token, logout }: { id: string; token: string; logout: () => void }) {
  const [record, setRecord] = useState<Access | null>(null);
  const [message, setMessage] = useState('');
  const [locked, setLocked] = useState(false);
  const [pending, setPending] = useState(true);
  const [reason, setReason] = useState<Reason | ''>('');
  const [updated, setUpdated] = useState<Date>();
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef<AbortController | null>(null);
  const expire = useRef(logout);
  useEffect(() => {
    expire.current = logout;
  }, [logout]);
  const reduced = useReducedMotion();

  const request = useCallback(
    async (command?: ShopEntitlementCommand) => {
      if (flight.current || storedToken() !== token) return;
      const controller = new AbortController();
      flight.current = controller;
      const stale = () => controller.signal.aborted || storedToken() !== token;
      try {
        const res = await fetch(
          `${api}/api/v1/admin/shops/${encodeURIComponent(id)}/entitlements/carrier-performance`,
          {
            method: command ? 'PUT' : 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              ...(command && { 'Content-Type': 'application/json' }),
            },
            body: command && JSON.stringify(command),
            signal: controller.signal,
            cache: 'no-store',
          }
        );
        if (stale()) return;
        if (res.status === 401) {
          expire.current();
          return;
        }
        const refused = await refusal(res);
        if (refused) {
          if (res.status === 403 || res.status === 404) setLocked(true);
          throw refused;
        }
        if (!res.ok) throw new Error();
        const data: Access | undefined = (await res.json()).data;
        // A write counts as done only when the server returns exactly the requested next version.
        if (
          !isAccess(data, id) ||
          (command &&
            (data.enabled !== command.enabled ||
              data.version !== command.expected_version + 1 ||
              data.source !== 'explicit'))
        )
          throw new Error();
        if (stale()) return;
        setRecord(data);
        setUpdated(new Date());
        if (command) setMessage(data.enabled ? 'Đã mở báo cáo' : 'Đã khóa báo cáo');
      } catch (err) {
        if (stale()) return;
        setRecord(null);
        setMessage(
          err instanceof DecisionError
            ? err.message
            : command
              ? 'Chưa rõ kết quả. Tải lại để xem.'
              : 'Không tải được quyền.'
        );
      } finally {
        if (!controller.signal.aborted) {
          flight.current = null;
          setPending(false);
          dialog.current?.close();
        }
      }
    },
    [id, token]
  );

  useEffect(() => {
    // The first read starts after the commit; an unmount before then cancels it.
    let live = true;
    void Promise.resolve().then(() => {
      if (live) void request();
    });
    return () => {
      live = false;
      flight.current?.abort();
      flight.current = null;
    };
  }, [request]);

  function start(command?: ShopEntitlementCommand) {
    if (flight.current || storedToken() !== token) return;
    setPending(true);
    setMessage('');
    if (!command) setRecord(null);
    void request(command);
  }

  const action = record?.enabled ? 'Khóa báo cáo' : 'Mở báo cáo';
  const fade = {
    initial: { opacity: reduced ? 1 : 0 },
    animate: { opacity: 1 },
    transition: { duration: reduced ? 0 : MOTION.base, ease: EASE_OUT },
  };

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-4 sm:p-8">
      <Link
        href="/admin/shops"
        className="inline-flex items-center gap-2 text-sm text-(--text-secondary) hover:text-(--text-primary)"
      >
        <ArrowLeft aria-hidden="true" size={16} />
        Cửa hàng
      </Link>
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Quyền dùng</h1>
        <div className="flex items-center gap-2 text-sm text-(--text-secondary)">
          {updated && (
            <time dateTime={updated.toISOString()} className="tabular-nums">
              {updated.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
            </time>
          )}
          <button
            type="button"
            title="Tải lại quyền"
            aria-label="Tải lại quyền"
            disabled={pending || locked}
            onClick={() => start()}
            className="btn-secondary inline-flex h-10 w-10 items-center justify-center rounded-lg p-0 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" size={16} />
          </button>
        </div>
      </header>
      <section
        aria-busy={pending}
        className="min-h-44 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
      >
        {record ? (
          <>
            <h2 className="mb-4 break-words font-semibold">{record.shop_name}</h2>
            <motion.div
              key={String(record.enabled)}
              {...fade}
              className="flex flex-wrap items-center gap-3 border-t border-(--border-subtle) pt-4"
            >
              <ChartNoAxesColumn aria-hidden="true" className="text-(--primary)" />
              <div className="mr-auto min-w-0">
                <h3 className="font-medium">Hiệu suất hãng</h3>
                <p className="flex items-center gap-2 text-sm">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${
                      record.enabled
                        ? 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
                        : 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                    }`}
                  >
                    {record.enabled ? (
                      <LockOpen aria-hidden="true" size={14} />
                    ) : (
                      <Lock aria-hidden="true" size={14} />
                    )}
                    {record.enabled ? 'Đang mở' : 'Đã khóa'}
                  </span>
                  <span className="text-(--text-secondary)">
                    {record.source === 'default' ? 'Mặc định' : 'Đã đặt riêng'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setReason('');
                  dialog.current?.showModal();
                }}
                className={`${record.enabled ? 'btn-danger' : 'btn-primary'} inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50`}
              >
                {action}
              </button>
            </motion.div>
          </>
        ) : pending ? (
          <div aria-label="Đang tải quyền" className="space-y-5">
            <Skeleton className="h-6 w-40 rounded" />
            <Skeleton className="h-14 rounded" />
          </div>
        ) : null}
        {message && (
          <motion.p
            key={message}
            {...fade}
            role={record ? 'status' : 'alert'}
            className={`my-3 text-sm font-medium ${
              record ? 'text-(--status-ok-text)' : 'text-(--status-risk-text)'
            }`}
          >
            {message}
          </motion.p>
        )}
        {!pending && !locked && !record && (
          <button
            type="button"
            onClick={() => start()}
            className="btn-primary inline-flex h-10 items-center rounded-lg px-4"
          >
            Tải lại quyền
          </button>
        )}
      </section>
      <dialog
        ref={dialog}
        aria-labelledby="decision-title"
        onCancel={(e) => {
          if (pending) e.preventDefault();
        }}
        className="m-auto w-11/12 max-w-md rounded-xl border border-(--border-subtle) bg-(--bg-card) p-6 text-(--text-primary) shadow-lg backdrop:bg-black/40"
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (record && reason)
              start({ enabled: !record.enabled, expected_version: record.version, reason });
          }}
        >
          <h2 id="decision-title" className="text-xl font-bold">
            {action}
          </h2>
          <p className="break-words text-(--text-secondary)">{record?.shop_name}</p>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="decision-reason" className="text-sm font-medium">
              Lý do
            </label>
            <select
              id="decision-reason"
              required
              disabled={pending}
              value={reason}
              onChange={(e) => setReason(e.target.value as Reason)}
              className="input h-10 w-full rounded-lg px-3"
            >
              <option value="">Chọn lý do</option>
              <option value="SHOP_REQUEST">Shop yêu cầu</option>
              <option value="PLATFORM_REVIEW">Rà soát quyền</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => dialog.current?.close()}
              className="btn-secondary inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Giữ nguyên
            </button>
            <button
              type="submit"
              disabled={!reason || pending}
              aria-busy={pending || undefined}
              className={`${record?.enabled ? 'btn-danger' : 'btn-primary'} relative inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <span className={pending ? 'opacity-0' : undefined}>{action}</span>
              {pending && (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center"
                >
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" />
                </span>
              )}
            </button>
          </div>
        </form>
      </dialog>
    </main>
  );
}
