'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, KeyRound, Loader2, Lock, LockOpen, RefreshCw } from 'lucide-react';
import type {
  ShopCapabilityCommand,
  ShopCapabilityId,
  ShopCapabilityListResponse,
  ShopCapabilityResponse,
  ShopCapabilityState,
  ShopLifecycleRecord,
  ShopLimitsCommand,
  ShopLimitsResponse,
  ShopLimitValues,
} from '@shipde/contracts';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/button';
import {
  DecisionDialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EASE_OUT, MOTION } from '@/components/ui/motion';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import {
  CAPABILITIES,
  CAPABILITY_LABEL,
  count,
  inactiveShopMessage,
  isCapability,
  LIMIT_KEYS,
  LIMIT_LABEL,
  sourceText,
  usageText,
} from '@/features/shop-entitlements/admin-labels';
import { StepUpSignIn, needsStepUp, stepUpMessage } from '@/features/shop-security/StepUp';

/** A refusal the operator can act on; anything else is an unknown outcome. */
class DecisionError extends Error {
  constructor(
    message: string,
    /** The session must sign in again with MFA (FEAT-ADM-07 step-up); nothing was written. */
    readonly stepUp = false
  ) {
    super(message);
  }
}

type Catalog = ShopCapabilityListResponse['data'];
type Limits = ShopLimitsResponse['data'];
type Reason = ShopCapabilityCommand['reason'];
type LimitKey = keyof ShopLimitValues;
const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const DENIED = 'Không có quyền quản lý.';
const NOTE_MAX = 500;

const REASONS: [Reason, string][] = [
  ['SHOP_REQUEST', 'Shop yêu cầu'],
  ['PLATFORM_REVIEW', 'Rà soát quyền'],
  ['TRIAL', 'Dùng thử'],
];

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

function isCatalog(data: Catalog | undefined, id: string): data is Catalog {
  return (
    !!data &&
    data.merchant_id === id &&
    typeof data.shop_name === 'string' &&
    Array.isArray(data.capabilities) &&
    CAPABILITIES.every((c) =>
      isCapability(
        data.capabilities.find((s) => s.capability_id === c),
        c
      )
    )
  );
}

function isLimits(data: Limits | undefined, id: string): data is Limits {
  return (
    !!data &&
    data.merchant_id === id &&
    count(data.version) &&
    LIMIT_KEYS.every(
      (k) => count(data.usage?.[k]) && (data.limits?.[k] === null || count(data.limits?.[k]))
    )
  );
}

type Errors = Partial<Record<string, string>>;
type Notice = { text: string; kind: 'success' | 'limits' | 'error' };

/** Shared reason + note validation (D2); returns field errors keyed by input id. */
function checkReasonNote(prefix: string, reason: string, note: string): Errors {
  const errors: Errors = {};
  if (!reason) errors[`${prefix}-reason`] = 'Chọn lý do.';
  const text = note.trim();
  if (!text) errors[`${prefix}-note`] = 'Nhập ghi chú.';
  else if (text.length > NOTE_MAX) errors[`${prefix}-note`] = `Ghi chú tối đa ${NOTE_MAX} ký tự.`;
  return errors;
}

function focusFirst(errors: Errors) {
  const first = Object.keys(errors)[0];
  if (first) requestAnimationFrame(() => document.getElementById(first)?.focus());
}

function FieldError({ id, errors }: { id: string; errors: Errors }) {
  if (!errors[id]) return null;
  return (
    <p id={`${id}-error`} role="alert" className="text-sm text-(--status-risk-text)">
      {errors[id]}
    </p>
  );
}

const invalidProps = (id: string, errors: Errors) =>
  errors[id] ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {};

function ReasonNote({
  prefix,
  reason,
  note,
  setReason,
  setNote,
  errors,
  disabled,
}: {
  prefix: string;
  reason: Reason | '';
  note: string;
  setReason: (r: Reason | '') => void;
  setNote: (n: string) => void;
  errors: Errors;
  disabled: boolean;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={`${prefix}-reason`} className="text-sm font-medium">
          Lý do
        </label>
        <select
          id={`${prefix}-reason`}
          disabled={disabled}
          value={reason}
          onChange={(e) => setReason(e.target.value as Reason | '')}
          className="input h-10 w-full rounded-lg px-3"
          {...invalidProps(`${prefix}-reason`, errors)}
        >
          <option value="">Chọn lý do</option>
          {REASONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <FieldError id={`${prefix}-reason`} errors={errors} />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={`${prefix}-note`} className="text-sm font-medium">
          Ghi chú
        </label>
        <textarea
          id={`${prefix}-note`}
          disabled={disabled}
          value={note}
          rows={2}
          onChange={(e) => setNote(e.target.value)}
          className="input w-full rounded-lg px-3 py-2"
          {...invalidProps(`${prefix}-note`, errors)}
        />
        <FieldError id={`${prefix}-note`} errors={errors} />
      </div>
    </>
  );
}

function Control({ id, token, logout }: { id: string; token: string; logout: () => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [locked, setLocked] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const [pending, setPending] = useState(true);
  const [updated, setUpdated] = useState<Date>();
  // Capability decision dialog.
  const [target, setTarget] = useState<ShopCapabilityState | null>(null);
  const [reason, setReason] = useState<Reason | ''>('');
  const [note, setNote] = useState('');
  const [until, setUntil] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  // Limits form.
  const [draft, setDraft] = useState<Record<LimitKey, string>>(
    () => Object.fromEntries(LIMIT_KEYS.map((k) => [k, ''])) as Record<LimitKey, string>
  );
  const [limitReason, setLimitReason] = useState<Reason | ''>('');
  const [limitNote, setLimitNote] = useState('');
  const [limitErrors, setLimitErrors] = useState<Errors>({});
  const flight = useRef<AbortController | null>(null);
  const expire = useRef(logout);
  useEffect(() => {
    expire.current = logout;
  }, [logout]);
  const reduced = useReducedMotion();
  const base = `${api}/api/v1/admin/shops/${encodeURIComponent(id)}`;

  const request = useCallback(
    async (path: string, controller: AbortController, body?: unknown) => {
      if (controller.signal.aborted || storedToken() !== token) return null;
      const res = await fetch(`${base}${path}`, {
        method: body ? 'PUT' : 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
      });
      if (controller.signal.aborted || storedToken() !== token) return null;
      if (res.status === 401) {
        expire.current();
        return null;
      }
      return res;
    },
    [base, token]
  );

  const call = useCallback(
    async <T,>(path: string, controller: AbortController, body?: unknown): Promise<T | null> => {
      const res = await request(path, controller, body);
      if (!res) return null;
      if (res.status === 403 || res.status === 404) setLocked(true);
      if (res.status === 403) {
        const error = (await res.json().catch(() => null))?.error;
        // L7: like shop security, a missing or stale MFA refuses the change (nothing was written)
        // and offers sign-in again; the page stops asking the server until then.
        if (needsStepUp(error?.code))
          throw new DecisionError(
            stepUpMessage(body === undefined ? 'xem quyền dùng' : 'đổi quyền dùng hoặc hạn mức'),
            true
          );
        if (error?.code !== 'SHOP_INACTIVE') throw new DecisionError(DENIED);
        const lifecycle = await request('/lifecycle', controller).catch(() => null);
        const record: ShopLifecycleRecord | undefined = lifecycle?.ok
          ? (await lifecycle.json().catch(() => null))?.data
          : undefined;
        throw new DecisionError(
          inactiveShopMessage(record?.merchant_id === id ? record.state : null)
        );
      }
      if (res.status === 404) throw new DecisionError('Không tìm thấy cửa hàng.');
      if (res.status === 409) throw new DecisionError('Quyền vừa đổi. Tải lại rồi chọn lại.');
      if (res.status === 400) throw new DecisionError('Chưa lưu. Kiểm tra lý do và ghi chú.');
      if (!res.ok) throw new Error();
      return (await res.json()).data as T;
    },
    [id, request]
  );

  const run = useCallback(
    async (
      work: (c: AbortController) => Promise<string | null>,
      failure: string,
      successKind: 'success' | 'limits' = 'success'
    ) => {
      if (flight.current || storedToken() !== token) return;
      const controller = new AbortController();
      flight.current = controller;
      const stale = () => controller.signal.aborted || storedToken() !== token;
      try {
        const done = await work(controller);
        if (stale() || done === null) return;
        setUpdated(new Date());
        setNotice(done ? { text: done, kind: successKind } : null);
      } catch (err) {
        if (stale()) return;
        // Any refusal or unknown outcome requires a reload before a new decision.
        setCatalog(null);
        setLimits(null);
        if (err instanceof DecisionError && err.stepUp) setStepUp(true);
        setNotice({ text: err instanceof DecisionError ? err.message : failure, kind: 'error' });
      } finally {
        if (!controller.signal.aborted) {
          flight.current = null;
          setPending(false);
          setTarget(null);
        }
      }
    },
    [token]
  );

  const load = useCallback(
    () =>
      run(async (c) => {
        const caps = await call<Catalog>('/entitlements', c);
        if (caps === null) return null;
        const lim = await call<Limits>('/limits', c);
        if (lim === null) return null;
        if (!isCatalog(caps, id) || !isLimits(lim, id)) throw new Error();
        setCatalog(caps);
        setLimits(lim);
        setDraft(
          Object.fromEntries(
            LIMIT_KEYS.map((k) => [k, lim.limits[k] === null ? '' : String(lim.limits[k])])
          ) as Record<LimitKey, string>
        );
        return '';
      }, 'Không tải được quyền.'),
    [call, run, id]
  );

  useEffect(() => {
    // The first read starts after the commit; an unmount before then cancels it.
    let live = true;
    void Promise.resolve().then(() => {
      if (live) void load();
    });
    return () => {
      live = false;
      flight.current?.abort();
      flight.current = null;
    };
  }, [load]);

  function begin() {
    if (flight.current || storedToken() !== token) return false;
    setPending(true);
    setNotice(null);
    return true;
  }

  function reload() {
    if (!begin()) return;
    setCatalog(null);
    setLimits(null);
    void load();
  }

  function openDecision(s: ShopCapabilityState) {
    setTarget(s);
    setReason('');
    setNote('');
    setUntil('');
    setErrors({});
  }

  function decide(e: React.FormEvent) {
    e.preventDefault();
    if (!target || !catalog) return;
    const found = checkReasonNote('decision', reason, note);
    let effective_until: string | null = null;
    if (until) {
      const at = new Date(until);
      if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now())
        found['decision-until'] = 'Thời hạn phải ở tương lai.';
      else effective_until = at.toISOString();
    }
    setErrors(found);
    if (Object.keys(found).length) return focusFirst(found);
    const command: ShopCapabilityCommand = {
      enabled: !target.enabled,
      expected_version: target.version,
      reason: reason as Reason,
      note: note.trim(),
      effective_until,
    };
    const label = CAPABILITY_LABEL[target.capability_id];
    if (!begin()) return;
    void run(async (c) => {
      const data = await call<ShopCapabilityResponse['data']>(
        `/entitlements/${target.capability_id}`,
        c,
        command
      );
      if (data === null) return null;
      const after = data.capability;
      // A write counts as done only when the server returns exactly the requested next version.
      if (
        data.merchant_id !== id ||
        !isCapability(after, target.capability_id) ||
        after.enabled !== command.enabled ||
        after.version !== command.expected_version + 1 ||
        after.source !== 'explicit'
      )
        throw new Error();
      setCatalog({
        ...catalog,
        capabilities: catalog.capabilities.map((s) =>
          s.capability_id === after.capability_id ? after : s
        ),
      });
      return `${after.enabled ? 'Đã mở' : 'Đã khóa'}: ${label}`;
    }, 'Chưa rõ kết quả. Tải lại để xem.');
  }

  function saveLimits(e: React.FormEvent) {
    e.preventDefault();
    if (!limits) return;
    const found: Errors = {};
    const values = {} as ShopLimitValues;
    for (const k of LIMIT_KEYS) {
      const raw = draft[k].trim();
      if (!raw) values[k] = null;
      else if (!/^\d{1,6}$/.test(raw) || Number(raw) > 100000)
        found[`limit-${k}`] = 'Nhập số nguyên từ 0 đến 100000, hoặc để trống là không giới hạn.';
      else values[k] = Number(raw);
    }
    Object.assign(found, checkReasonNote('limits', limitReason, limitNote));
    setLimitErrors(found);
    if (Object.keys(found).length) return focusFirst(found);
    const command: ShopLimitsCommand = {
      expected_version: limits.version,
      reason: limitReason as Reason,
      note: limitNote.trim(),
      limits: values,
    };
    if (!begin()) return;
    void run(
      async (c) => {
        const data = await call<Limits>('/limits', c, command);
        if (data === null) return null;
        if (
          !isLimits(data, id) ||
          data.version !== command.expected_version + 1 ||
          LIMIT_KEYS.some((k) => data.limits[k] !== values[k])
        )
          throw new Error();
        setLimits(data);
        setLimitReason('');
        setLimitNote('');
        return 'Đã lưu hạn mức';
      },
      'Chưa rõ kết quả. Tải lại để xem.',
      'limits'
    );
  }

  const fade = {
    initial: { opacity: reduced ? 1 : 0 },
    animate: { opacity: 1 },
    transition: { duration: reduced ? 0 : MOTION.base, ease: EASE_OUT },
  };
  const action = target?.enabled ? 'Khóa' : 'Mở';
  const ready = catalog && limits;

  return (
    <main className="console-page console-stack bg-(--bg-app) md:px-6!">
      <PageHeader
        title="Quyền dùng"
        icon={KeyRound}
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
              onClick={reload}
              className="btn-secondary inline-flex h-10 w-10 items-center justify-center rounded-lg p-0 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw aria-hidden="true" size={16} />
            </button>
          </div>
        }
      />
      {notice && notice.kind !== 'limits' && (
        <motion.div
          key={notice.text}
          {...fade}
          role={notice.kind === 'success' ? 'status' : 'alert'}
          className="space-y-3"
        >
          <p
            className={`text-sm font-medium ${notice.kind === 'success' ? 'text-(--status-ok-text)' : 'text-(--status-risk-text)'}`}
          >
            {notice.text}
          </p>
          {stepUp && notice.kind === 'error' && <StepUpSignIn logout={logout} />}
        </motion.div>
      )}
      <section
        aria-busy={pending}
        aria-labelledby="capabilities-title"
        className="min-h-44 rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
      >
        {ready ? (
          <>
            <h2 id="capabilities-title" className="mb-1 break-words font-semibold">
              {catalog.shop_name}
            </h2>
            <p className="mb-3 text-sm text-(--text-secondary)">
              Tắt một quyền chỉ chặn thao tác mới của tính năng đó. Dữ liệu cũ vẫn được giữ.
            </p>
            <ul className="divide-y divide-(--border-subtle) border-t border-(--border-subtle)">
              {CAPABILITIES.map((cid) => {
                const s = catalog.capabilities.find((c) => c.capability_id === cid);
                if (!s) return null;
                return (
                  <li
                    key={cid}
                    data-testid={`capability-${cid}`}
                    className="flex flex-wrap items-center gap-3 py-3"
                  >
                    <div className="mr-auto min-w-0">
                      <h3 className="font-medium">{CAPABILITY_LABEL[cid]}</h3>
                      <p className="flex flex-wrap items-center gap-2 text-sm">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${
                            s.enabled
                              ? 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
                              : 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                          }`}
                        >
                          {s.enabled ? (
                            <LockOpen aria-hidden="true" size={14} />
                          ) : (
                            <Lock aria-hidden="true" size={14} />
                          )}
                          {s.enabled ? 'Đang mở' : 'Đã khóa'}
                        </span>
                        <span className="text-(--text-secondary)">{sourceText(s)}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={pending}
                      aria-label={`${s.enabled ? 'Khóa' : 'Mở'} ${CAPABILITY_LABEL[cid]}`}
                      onClick={() => openDecision(s)}
                      className={`${s.enabled ? 'btn-danger' : 'btn-primary'} inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                      {s.enabled ? 'Khóa' : 'Mở'}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : pending ? (
          <div aria-label="Đang tải quyền" className="space-y-5">
            <Skeleton className="h-6 w-40 rounded" />
            <Skeleton className="h-14 rounded" />
            <Skeleton className="h-14 rounded" />
          </div>
        ) : locked ? (
          <p data-testid="capabilities-withheld" className="text-sm text-(--text-secondary)">
            Danh sách quyền đang ẩn để không dùng dữ liệu cũ. Làm theo thông báo phía trên rồi mở
            lại trang này.
          </p>
        ) : null}
        {!pending && !locked && !ready && (
          <button
            type="button"
            onClick={reload}
            className="btn-primary inline-flex h-10 items-center rounded-lg px-4"
          >
            Tải lại quyền
          </button>
        )}
      </section>
      {ready && (
        <section
          aria-labelledby="limits-title"
          className="rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5"
        >
          <h2 id="limits-title" className="mb-1 font-semibold">
            Hạn mức tài nguyên
          </h2>
          <p className="mb-3 text-sm text-(--text-secondary)">
            Để trống là không giới hạn. Hạn mức chỉ chặn thêm mới, mời hoặc kích hoạt lại; không xóa
            gì đang có.
          </p>
          <form noValidate className="space-y-4" onSubmit={saveLimits}>
            {LIMIT_KEYS.map((k) => {
              const fid = `limit-${k}`;
              const used = limits.usage[k];
              const raw = draft[k].trim();
              const below = /^\d+$/.test(raw) && Number(raw) < used;
              return (
                <div key={k} className="flex min-w-0 flex-col gap-1" data-testid={`limit-${k}`}>
                  <label htmlFor={fid} className="text-sm font-medium">
                    {LIMIT_LABEL[k]}
                  </label>
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      id={fid}
                      inputMode="numeric"
                      disabled={pending}
                      value={draft[k]}
                      placeholder="Không giới hạn"
                      onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                      className="input h-10 w-36 rounded-lg px-3 tabular-nums"
                      {...invalidProps(fid, limitErrors)}
                    />
                    <span className="text-sm tabular-nums text-(--text-secondary)">
                      {usageText(used, limits.limits[k])}
                    </span>
                  </div>
                  {below && (
                    <p className="text-sm text-(--status-warn-text)">
                      Thấp hơn mức đang dùng ({used}). Không xóa gì, chỉ chặn thêm mới.
                    </p>
                  )}
                  <FieldError id={fid} errors={limitErrors} />
                </div>
              );
            })}
            <ReasonNote
              prefix="limits"
              reason={limitReason}
              note={limitNote}
              setReason={setLimitReason}
              setNote={setLimitNote}
              errors={limitErrors}
              disabled={pending}
            />
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={pending}
                className="btn-primary inline-flex h-10 items-center rounded-lg px-4 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Lưu hạn mức
              </button>
              <span aria-live="polite" className="text-sm font-medium text-(--status-ok-text)">
                {notice?.kind === 'limits' && notice.text}
              </span>
            </div>
          </form>
        </section>
      )}
      <DecisionDialog open={!!target} busy={pending} onCancel={() => setTarget(null)}>
        <form noValidate onSubmit={decide}>
          <DialogHeader>
            <DialogTitle>
              {target ? `${action} ${CAPABILITY_LABEL[target.capability_id]}` : ''}
            </DialogTitle>
            <DialogDescription className="break-words">{catalog?.shop_name}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <ReasonNote
              prefix="decision"
              reason={reason}
              note={note}
              setReason={setReason}
              setNote={setNote}
              errors={errors}
              disabled={pending}
            />
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor="decision-until" className="text-sm font-medium">
                Hết hạn (không bắt buộc)
              </label>
              <input
                id="decision-until"
                type="datetime-local"
                disabled={pending}
                value={until}
                onChange={(e) => setUntil(e.target.value)}
                className="input h-10 w-full rounded-lg px-3"
                {...invalidProps('decision-until', errors)}
              />
              <FieldError id="decision-until" errors={errors} />
              <p className="text-xs text-(--text-secondary)">Sau thời hạn, quyền về mặc định.</p>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              disabled={pending}
              onClick={() => setTarget(null)}
              variant="secondary"
            >
              Giữ nguyên
            </Button>
            <Button
              type="submit"
              disabled={pending}
              aria-busy={pending || undefined}
              variant={target?.enabled ? 'destructive-solid' : 'default'}
              className="relative"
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
            </Button>
          </DialogFooter>
        </form>
      </DecisionDialog>
    </main>
  );
}
