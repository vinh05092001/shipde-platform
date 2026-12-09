'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Loader2, LogOut, RefreshCw, ShieldCheck, ShieldAlert } from 'lucide-react';
import { Skeleton } from '@/components/ui/Skeleton';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import {
  NOTE_MAX,
  REASONS,
  SecurityError,
  callSecurity,
  type Command,
  type Failure,
  type Reason,
  type SecurityState,
  type SecurityUser,
} from './shop-security-api';

/** What the operator must type before a destructive action is sent. */
export const CONFIRM_WORDS = { signOut: 'DANG XUAT', mfaReset: 'DAT LAI MFA' } as const;

const FAILURE_TEXT: Record<Failure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Không có quyền thao tác bảo mật.',
  mfa_required: 'Cần đăng nhập lại với xác thực hai yếu tố trước khi thao tác bảo mật.',
  not_found: 'Không tìm thấy cửa hàng hoặc người dùng.',
  rejected: 'Chưa lưu. Kiểm tra lý do và ghi chú.',
  conflict: 'Cài đặt vừa đổi. Tải lại rồi thao tác lại.',
  unavailable: 'Chưa rõ kết quả. Tải lại để xem.',
};

type Pending = { command: Command; title: string; confirmWord: string | null; target: string };

function describe(command: Command, state: SecurityState, user?: SecurityUser): Pending {
  switch (command.kind) {
    case 'settings':
      return {
        command,
        title: command.require_mfa_all_staff
          ? 'Bắt buộc MFA cho mọi nhân viên'
          : 'Bỏ bắt buộc MFA cho nhân viên',
        confirmWord: null,
        target: state.shop_name,
      };
    case 'revoke-shop':
      return {
        command,
        title: 'Đăng xuất mọi phiên của cửa hàng',
        confirmWord: CONFIRM_WORDS.signOut,
        target: state.shop_name,
      };
    case 'revoke-user':
      return {
        command,
        title: 'Đăng xuất người dùng',
        confirmWord: CONFIRM_WORDS.signOut,
        target: user?.full_name ?? '',
      };
    case 'mfa-reset':
      return {
        command,
        title: 'Đặt lại MFA',
        confirmWord: CONFIRM_WORDS.mfaReset,
        target: user?.full_name ?? '',
      };
  }
}

function done(command: Command, state: SecurityState): string {
  const revoked = state.outcome?.revoked_sessions_count ?? 0;
  switch (command.kind) {
    case 'settings':
      return command.require_mfa_all_staff
        ? 'Đã bắt buộc MFA cho mọi nhân viên.'
        : 'Đã bỏ bắt buộc MFA cho nhân viên.';
    case 'revoke-shop':
    case 'revoke-user':
      return `Đã đăng xuất ${revoked} phiên.`;
    case 'mfa-reset':
      return `Đã đặt lại MFA và đăng xuất ${revoked} phiên. Người dùng phải thiết lập MFA ở lần đăng nhập sau.`;
  }
}

export function ShopSecurityPanel({
  id,
  token,
  logout,
}: {
  id: string;
  token: string;
  logout: () => void;
}) {
  const [state, setState] = useState<SecurityState | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(true);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState<Reason | ''>('');
  const [note, setNote] = useState('');
  const [typed, setTyped] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef<AbortController | null>(null);
  const expire = useRef(logout);
  useEffect(() => {
    expire.current = logout;
  }, [logout]);

  const run = useCallback(
    async (write?: { command: Command; version: number; reason: Reason; note: string }) => {
      if (flight.current || storedToken() !== token) return;
      const controller = new AbortController();
      flight.current = controller;
      const stale = () => controller.signal.aborted || storedToken() !== token;
      setBusy(true);
      setNotice('');
      setFailure(null);
      try {
        const next = await callSecurity(id, token, controller.signal, write);
        if (stale()) return;
        setState(next);
        if (write) setNotice(done(write.command, next));
      } catch (err) {
        if (stale()) return;
        const kind = err instanceof SecurityError ? err.kind : 'unavailable';
        if (kind === 'unauthenticated') {
          expire.current();
          return;
        }
        // Any refusal or unknown outcome drops the old state so nothing stale can be acted on.
        setState(null);
        setFailure(kind);
      } finally {
        if (!controller.signal.aborted) {
          flight.current = null;
          setBusy(false);
          dialog.current?.close();
          setPending(null);
        }
      }
    },
    [id, token]
  );

  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => {
      if (live) void run();
    });
    return () => {
      live = false;
      flight.current?.abort();
      flight.current = null;
    };
  }, [run]);

  function open(command: Command, user?: SecurityUser) {
    if (!state || busy) return;
    setPending(describe(command, state, user));
    setReason('');
    setNote('');
    setTyped('');
    dialog.current?.showModal();
  }

  const noteLength = [...note.trim()].length;
  const confirmed = !pending?.confirmWord || typed.trim() === pending.confirmWord;
  const canSubmit =
    !!state && !!pending && !!reason && noteLength <= NOTE_MAX && confirmed && !busy;
  const needsSignIn = failure === 'mfa_required';
  const terminal = failure === 'forbidden' || failure === 'not_found' || needsSignIn;

  return (
    <main className="mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
      <Link
        href="/admin/shops"
        className="inline-flex items-center gap-2 text-sm text-(--text-secondary) hover:text-(--text-primary)"
      >
        <ArrowLeft aria-hidden="true" size={16} />
        Cửa hàng
      </Link>
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Bảo mật cửa hàng</h1>
        <button
          type="button"
          title="Tải lại"
          aria-label="Tải lại"
          disabled={busy || needsSignIn}
          onClick={() => void run()}
          className="btn-secondary inline-flex h-10 w-10 items-center justify-center rounded-lg p-0 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" size={16} />
        </button>
      </header>

      {notice && (
        <p
          role="status"
          data-testid="security-notice"
          className="text-sm font-medium text-(--status-ok-text)"
        >
          {notice}
        </p>
      )}
      {failure && (
        <div role="alert" data-testid="security-failure" className="space-y-3">
          <p className="text-sm font-medium text-(--status-risk-text)">{FAILURE_TEXT[failure]}</p>
          {needsSignIn && (
            <Link href="/" className="btn-secondary" onClick={logout}>
              Đăng nhập lại với xác thực hai yếu tố
            </Link>
          )}
          {!terminal && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run()}
              className="btn-primary inline-flex h-10 items-center rounded-lg px-4"
            >
              Tải lại
            </button>
          )}
        </div>
      )}

      {!state && busy && (
        <div aria-label="Đang tải cài đặt bảo mật" aria-busy="true" className="space-y-4">
          <Skeleton className="h-6 w-48 rounded" />
          <Skeleton className="h-24 rounded" />
        </div>
      )}

      {state && (
        <>
          <section
            aria-labelledby="shop-heading"
            aria-busy={busy}
            className="space-y-4 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
          >
            <h2 id="shop-heading" className="break-words font-semibold">
              {state.shop_name}
            </h2>
            <div className="flex flex-wrap items-center gap-3 border-t border-(--border-subtle) pt-4">
              {state.require_mfa_all_staff ? (
                <ShieldCheck aria-hidden="true" className="text-(--status-ok-text)" />
              ) : (
                <ShieldAlert aria-hidden="true" className="text-(--text-secondary)" />
              )}
              <div className="mr-auto min-w-0">
                <h3 className="font-medium">Bắt buộc MFA cho mọi nhân viên</h3>
                <p className="text-sm text-(--text-secondary)" data-testid="mfa-flag">
                  {state.require_mfa_all_staff ? 'Đang bật' : 'Đang tắt — chỉ Chủ shop bắt buộc'}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  open({ kind: 'settings', require_mfa_all_staff: !state.require_mfa_all_staff })
                }
                className="btn-primary inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {state.require_mfa_all_staff ? 'Tắt bắt buộc' : 'Bật bắt buộc'}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-(--border-subtle) pt-4">
              <LogOut aria-hidden="true" className="text-(--status-risk-text)" />
              <div className="mr-auto min-w-0">
                <h3 className="font-medium">Đăng xuất toàn bộ cửa hàng</h3>
                <p className="text-sm text-(--text-secondary)">
                  Thu hồi mọi phiên đang hoạt động của mọi người dùng trong cửa hàng.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => open({ kind: 'revoke-shop' })}
                className="btn-danger inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Đăng xuất tất cả
              </button>
            </div>
          </section>

          <section
            aria-labelledby="users-heading"
            className="rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
          >
            <h2 id="users-heading" className="mb-3 font-semibold">
              Người dùng
            </h2>
            {state.users.length === 0 ? (
              <p className="text-sm text-(--text-secondary)">Cửa hàng chưa có người dùng.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-(--text-secondary)">
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Người dùng
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        MFA
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">
                        Phiên
                      </th>
                      <th scope="col" className="py-2 font-medium">
                        <span className="sr-only">Thao tác</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.users.map((u) => (
                      <tr
                        key={u.user_id}
                        data-testid={`security-user-${u.user_id}`}
                        className="border-t border-(--border-subtle)"
                      >
                        <td className="py-2 pr-3">
                          <div className="font-medium">{u.full_name}</div>
                          <div className="text-xs text-(--text-secondary)">{u.role}</div>
                        </td>
                        <td className="py-2 pr-3">
                          {u.mfa_active
                            ? 'Đang dùng'
                            : u.mfa_enrollment_required
                              ? 'Chờ thiết lập lại'
                              : 'Chưa thiết lập'}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{u.active_sessions}</td>
                        <td className="py-2">
                          <div className="flex flex-wrap justify-end gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`Đăng xuất ${u.full_name}`}
                              onClick={() => open({ kind: 'revoke-user', user_id: u.user_id }, u)}
                              className="btn-secondary inline-flex h-9 items-center rounded-lg px-3 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Đăng xuất
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={`Đặt lại MFA của ${u.full_name}`}
                              onClick={() => open({ kind: 'mfa-reset', user_id: u.user_id }, u)}
                              className="btn-danger inline-flex h-9 items-center rounded-lg px-3 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Đặt lại MFA
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {state.users_truncated && (
              <p className="mt-3 text-sm text-(--text-secondary)">
                Chỉ hiện 200 người dùng đầu tiên.
              </p>
            )}
          </section>
        </>
      )}

      <dialog
        ref={dialog}
        aria-labelledby="security-dialog-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          if (!busy) setPending(null);
        }}
        className="m-auto w-11/12 max-w-md rounded-xl border border-(--border-subtle) bg-(--bg-card) p-6 text-(--text-primary) shadow-lg backdrop:bg-black/40"
      >
        {pending && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSubmit && state && reason)
                void run({ command: pending.command, version: state.version, reason, note });
            }}
          >
            <h2 id="security-dialog-title" className="text-xl font-bold">
              {pending.title}
            </h2>
            <p className="break-words text-(--text-secondary)">{pending.target}</p>
            <div className="flex flex-col gap-1">
              <label htmlFor="security-reason" className="text-sm font-medium">
                Lý do
              </label>
              <select
                id="security-reason"
                required
                disabled={busy}
                value={reason}
                onChange={(e) => setReason(e.target.value as Reason)}
                className="input h-10 w-full rounded-lg px-3"
              >
                <option value="">Chọn lý do</option>
                {REASONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="security-note" className="text-sm font-medium">
                Ghi chú (không bắt buộc)
              </label>
              <textarea
                id="security-note"
                rows={3}
                disabled={busy}
                value={note}
                aria-invalid={noteLength > NOTE_MAX || undefined}
                aria-describedby="security-note-count"
                onChange={(e) => setNote(e.target.value)}
                className="input w-full rounded-lg px-3 py-2"
              />
              <span
                id="security-note-count"
                className={`text-xs ${noteLength > NOTE_MAX ? 'text-(--status-risk-text)' : 'text-(--text-secondary)'}`}
              >
                {noteLength}/{NOTE_MAX}
              </span>
            </div>
            {pending.confirmWord && (
              <div className="flex flex-col gap-1">
                <label htmlFor="security-confirm" className="text-sm font-medium">
                  Gõ <strong>{pending.confirmWord}</strong> để xác nhận
                </label>
                <input
                  id="security-confirm"
                  autoComplete="off"
                  disabled={busy}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  className="input h-10 w-full rounded-lg px-3"
                />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => dialog.current?.close()}
                className="btn-secondary inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={!canSubmit}
                aria-busy={busy || undefined}
                className={`${pending.confirmWord ? 'btn-danger' : 'btn-primary'} relative inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50`}
              >
                <span className={busy ? 'opacity-0' : undefined}>Xác nhận</span>
                {busy && (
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
      </dialog>
    </main>
  );
}
