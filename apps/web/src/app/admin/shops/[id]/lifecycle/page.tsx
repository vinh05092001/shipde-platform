'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, Power, Loader2, RefreshCw } from 'lucide-react';
import type {
  ShopLifecycleCommand,
  ShopLifecycleReason,
  ShopLifecycleRecord,
  ShopLifecycleState,
} from '@shipde/contracts';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { EASE_OUT, MOTION } from '@/components/ui/motion';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import {
  LIFECYCLE_LABEL,
  LIFECYCLE_STATES,
  LifecycleBadge,
  REASON_LABEL,
  isLifecycleState,
  reasonsFor,
} from '@/features/shop-lifecycle/lifecycle';
import { StepUpSignIn, needsStepUp, stepUpMessage } from '@/features/shop-security/StepUp';

/** A refusal the operator can act on; anything else is an unknown outcome. */
class DecisionError extends Error {
  constructor(
    message: string,
    /** The shown state is still current (nothing was written). */
    readonly keep = false,
    /** Access is gone for this shop: no further reads from this panel. */
    readonly lock = false,
    /** The session must sign in again with MFA (FEAT-ADM-07 step-up). */
    readonly stepUp = false
  ) {
    super(message);
  }
}

const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const DENIED = 'Không có quyền quản lý trạng thái cửa hàng.';
const NOTE_MAX = 500;
/** SUSPENDED and CLOSED need the shop name typed before the change is sent. */
const needsTypedConfirmation = (state: ShopLifecycleState) =>
  state === 'SUSPENDED' || state === 'CLOSED';
const same = (a: string, b: string) =>
  a.normalize('NFC').trim().toLocaleLowerCase('vi') ===
  b.normalize('NFC').trim().toLocaleLowerCase('vi');

export default function LifecyclePage({ params }: { params: Promise<{ id: string }> }) {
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
  // A new session or shop remounts the panel, so no earlier answer can leak into it.
  return <Panel key={token + id} id={id} token={token} logout={logout} />;
}

function isRecord(data: ShopLifecycleRecord | undefined, id: string): data is ShopLifecycleRecord {
  return (
    !!data &&
    data.merchant_id === id &&
    typeof data.shop_name === 'string' &&
    isLifecycleState(data.state) &&
    Number.isSafeInteger(data.version) &&
    data.version >= 0 &&
    Array.isArray(data.history)
  );
}

async function refusal(res: Response, write: boolean): Promise<DecisionError | null> {
  const code = res.status === 403 ? (await res.json().catch(() => null))?.error?.code : undefined;
  // L13: like shop security, a missing or stale MFA refuses the change (nothing was written) and
  // offers sign-in again; the panel stops asking the server until then.
  if (res.status === 403 && needsStepUp(code))
    return new DecisionError(
      stepUpMessage(write ? 'đổi trạng thái cửa hàng' : 'xem trạng thái cửa hàng'),
      false,
      true,
      true
    );
  if (res.status === 403) return new DecisionError(DENIED, false, true);
  if (res.status === 404) return new DecisionError('Không tìm thấy cửa hàng.', false, true);
  if (res.status === 409)
    return new DecisionError('Trạng thái vừa được đổi ở nơi khác. Tải lại rồi chọn lại.');
  if (res.status === 400)
    return new DecisionError('Chưa lưu. Kiểm tra trạng thái, lý do và ghi chú.', true);
  return null;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

function Panel({ id, token, logout }: { id: string; token: string; logout: () => void }) {
  const [record, setRecord] = useState<ShopLifecycleRecord | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [locked, setLocked] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const [pending, setPending] = useState(true);
  const [target, setTarget] = useState<ShopLifecycleState | ''>('');
  const [reason, setReason] = useState<ShopLifecycleReason | ''>('');
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState('');
  const flight = useRef<AbortController | null>(null);
  const expire = useRef(logout);
  useEffect(() => {
    expire.current = logout;
  }, [logout]);
  const reduced = useReducedMotion();

  const request = useCallback(
    async (command?: ShopLifecycleCommand) => {
      if (flight.current || storedToken() !== token) return;
      const controller = new AbortController();
      flight.current = controller;
      const stale = () => controller.signal.aborted || storedToken() !== token;
      try {
        const res = await fetch(`${api}/api/v1/admin/shops/${encodeURIComponent(id)}/lifecycle`, {
          method: command ? 'PUT' : 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            ...(command && { 'Content-Type': 'application/json' }),
          },
          body: command && JSON.stringify(command),
          signal: controller.signal,
          cache: 'no-store',
        });
        if (stale()) return;
        if (res.status === 401) {
          expire.current();
          return;
        }
        const refused = await refusal(res, !!command);
        if (refused) throw refused;
        if (!res.ok) throw new Error();
        const data: ShopLifecycleRecord | undefined = (await res.json()).data;
        // A change counts only when the server returns the requested state at the next version.
        if (
          !isRecord(data, id) ||
          (command &&
            (data.state !== command.state || data.version !== command.expected_version + 1))
        )
          throw new Error();
        if (stale()) return;
        setRecord(data);
        if (command) {
          setMessage({ text: `Đã chuyển sang “${LIFECYCLE_LABEL[data.state]}”.`, ok: true });
          setTarget('');
          setReason('');
          setNote('');
          setTyped('');
        }
      } catch (err) {
        if (stale()) return;
        const decision = err instanceof DecisionError ? err : null;
        if (decision?.lock) setLocked(true);
        if (decision?.stepUp) setStepUp(true);
        // Only a refusal that wrote nothing keeps the shown state; anything else needs a reload.
        if (!decision?.keep) setRecord(null);
        setMessage({
          text:
            err instanceof DecisionError
              ? err.message
              : command
                ? 'Chưa rõ kết quả. Tải lại để xem trạng thái hiện tại.'
                : 'Không tải được trạng thái cửa hàng.',
          ok: false,
        });
      } finally {
        if (!controller.signal.aborted) {
          flight.current = null;
          setPending(false);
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

  function start(command?: ShopLifecycleCommand) {
    if (flight.current || storedToken() !== token) return;
    setPending(true);
    setMessage(null);
    if (!command) setRecord(null);
    void request(command);
  }

  const fade = {
    initial: { opacity: reduced ? 1 : 0 },
    animate: { opacity: 1 },
    transition: { duration: reduced ? 0 : MOTION.base, ease: EASE_OUT },
  };
  const choices = record ? LIFECYCLE_STATES.filter((s) => s !== record.state) : [];
  const trimmed = note.trim();
  const typedOk =
    !target || !needsTypedConfirmation(target) || same(typed, record?.shop_name ?? '');
  const ready =
    !!record &&
    !!target &&
    !!reason &&
    trimmed.length > 0 &&
    [...trimmed].length <= NOTE_MAX &&
    typedOk;

  return (
    <main className="console-page console-stack bg-(--bg-app) md:px-6!">
      <PageHeader
        title="Trạng thái hoạt động"
        icon={Power}
        secondaryActions={
          <Link
            href="/admin/shops"
            className="inline-flex items-center gap-2 text-sm text-(--text-secondary) hover:text-(--text-primary)"
          >
            <ArrowLeft aria-hidden="true" size={16} />
            Cửa hàng
          </Link>
        }
        meta={
          <button
            type="button"
            title="Tải lại trạng thái"
            aria-label="Tải lại trạng thái"
            disabled={pending || locked}
            onClick={() => start()}
            className="btn-secondary inline-flex h-10 w-10 items-center justify-center rounded-lg p-0 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw aria-hidden="true" size={16} />
          </button>
        }
      />

      <section
        aria-busy={pending}
        aria-label="Trạng thái hiện tại"
        className="min-h-32 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
      >
        {record ? (
          <motion.div key={record.version} {...fade} className="space-y-1">
            <h2 className="break-words font-semibold">{record.shop_name}</h2>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <LifecycleBadge state={record.state} />
              <span className="tabular-nums text-(--text-secondary)">
                Phiên bản {record.version}
              </span>
            </p>
          </motion.div>
        ) : pending ? (
          <div aria-label="Đang tải trạng thái" className="space-y-3">
            <Skeleton className="h-6 w-48 rounded" />
            <Skeleton className="h-5 w-32 rounded" />
          </div>
        ) : null}
        {message && (
          <motion.div
            key={message.text}
            {...fade}
            role={message.ok ? 'status' : 'alert'}
            className="mt-3 space-y-3"
          >
            <p
              className={`text-sm font-medium ${
                message.ok ? 'text-(--status-ok-text)' : 'text-(--status-risk-text)'
              }`}
            >
              {message.text}
            </p>
            {stepUp && !message.ok && <StepUpSignIn logout={logout} />}
          </motion.div>
        )}
        {!pending && !locked && !record && (
          <button
            type="button"
            onClick={() => start()}
            className="btn-primary mt-3 inline-flex h-10 items-center rounded-lg px-4"
          >
            Tải lại
          </button>
        )}
      </section>

      {record && (
        <form
          aria-label="Đổi trạng thái"
          className="space-y-4 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && target && reason)
              start({
                state: target,
                expected_version: record.version,
                reason,
                note: trimmed,
              });
          }}
        >
          <h2 className="font-semibold">Đổi trạng thái</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="lifecycle-state" className="text-sm font-medium">
                Trạng thái mới
              </label>
              <select
                id="lifecycle-state"
                required
                disabled={pending}
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value as ShopLifecycleState | '');
                  setReason('');
                  setTyped('');
                }}
                className="input h-10 w-full rounded-lg px-3"
              >
                <option value="">Chọn trạng thái</option>
                {choices.map((s) => (
                  <option key={s} value={s}>
                    {LIFECYCLE_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="lifecycle-reason" className="text-sm font-medium">
                Lý do
              </label>
              <select
                id="lifecycle-reason"
                required
                disabled={pending || !target}
                value={reason}
                onChange={(e) => setReason(e.target.value as ShopLifecycleReason | '')}
                className="input h-10 w-full rounded-lg px-3"
              >
                <option value="">Chọn lý do</option>
                {target &&
                  reasonsFor(target).map((r) => (
                    <option key={r} value={r}>
                      {REASON_LABEL[r]}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="lifecycle-note" className="text-sm font-medium">
              Ghi chú
            </label>
            <textarea
              id="lifecycle-note"
              required
              rows={3}
              maxLength={NOTE_MAX}
              disabled={pending}
              value={note}
              aria-describedby="lifecycle-note-count"
              onChange={(e) => setNote(e.target.value)}
              className="input w-full rounded-lg px-3 py-2"
            />
            <span id="lifecycle-note-count" className="text-xs tabular-nums text-(--text-muted)">
              {[...note].length}/{NOTE_MAX}
            </span>
          </div>
          {target && needsTypedConfirmation(target) && (
            <div className="flex flex-col gap-1">
              <label htmlFor="lifecycle-confirm" className="text-sm font-medium">
                Nhập tên cửa hàng “{record.shop_name}” để xác nhận
              </label>
              <input
                id="lifecycle-confirm"
                autoComplete="off"
                disabled={pending}
                value={typed}
                aria-invalid={typed.length > 0 && !typedOk}
                onChange={(e) => setTyped(e.target.value)}
                className="input h-10 w-full rounded-lg px-3"
              />
              <p className="text-xs text-(--text-secondary)">
                {target === 'CLOSED'
                  ? 'Chỉ chủ cửa hàng còn đăng nhập để xem và xuất dữ liệu.'
                  : 'Cửa hàng không tạo được đơn, báo giá hay hẹn lấy hàng mới.'}
              </p>
            </div>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!ready || pending}
              aria-busy={pending || undefined}
              className={`${target && target !== 'ACTIVE' ? 'btn-danger' : 'btn-primary'} relative inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <span className={pending ? 'opacity-0' : undefined}>Lưu trạng thái</span>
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
      )}

      {record && (
        <section
          aria-label="Lịch sử trạng thái"
          className="rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
        >
          <h2 className="mb-3 font-semibold">Lịch sử</h2>
          {record.history.length === 0 ? (
            <p className="text-sm text-(--text-secondary)">Chưa có thay đổi nào.</p>
          ) : (
            <ol className="space-y-3">
              {record.history.map((h) => (
                <li
                  key={`${h.version}-${h.changed_at}`}
                  className="border-t border-(--border-subtle) pt-3 text-sm first:border-t-0 first:pt-0"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {h.previous_state && <LifecycleBadge state={h.previous_state} />}
                    {h.previous_state && <span aria-hidden="true">→</span>}
                    <LifecycleBadge state={h.state} />
                    <time dateTime={h.changed_at} className="tabular-nums text-(--text-secondary)">
                      {when(h.changed_at)}
                    </time>
                  </div>
                  {h.reason && <p className="mt-1 font-medium">{REASON_LABEL[h.reason]}</p>}
                  {h.note && <p className="break-words text-(--text-secondary)">{h.note}</p>}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </main>
  );
}
