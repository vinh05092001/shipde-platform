'use client';

import { readBrowserSession, sessionFetch as fetch } from '@/lib/session-transport';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowDownLeft, ArrowUpRight, Layers, ReceiptText, RefreshCw } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { RenewalRefundQueue } from '@/features/billing-usage/RenewalRefundQueue';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import { checkUsage, currentMonth, labels, monthPattern, zone, type Usage } from './usage';

const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const number = new Intl.NumberFormat('vi-VN');
const money = (v: number | null) => (v === null ? '—' : number.format(v) + ' ₫');
const time = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  timeZone: zone,
});
const kinds = [
  { key: 'charges', label: 'Ghi phí', amount: 'gross_charge_vnd', Icon: ReceiptText },
  { key: 'waivers', label: 'Miễn phí', amount: 'waiver_vnd', Icon: ArrowDownLeft },
  { key: 'reinstatements', label: 'Khôi phục', amount: 'reinstatement_vnd', Icon: ArrowUpRight },
] as const;
type Kind = (typeof kinds)[number]['key'];
type Result = { key: string; data?: Usage; status?: number; ref?: string };

export default function FinancePage() {
  const { token: session, logout, isHydrating } = useAuth();
  const stored = useStoredToken();
  const token = session === stored ? session : null;
  const reduced = useReducedMotion();
  const [period, setPeriod] = useState('');
  const [showRenewals, setShowRenewals] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Result>();
  const [selected, select] = useState<Kind | null>(null);
  const logoutRef = useRef(logout);
  useEffect(() => {
    logoutRef.current = logout;
  }, [logout]);
  useEffect(() => {
    const sync = () => {
      const url = new URL(location.href);
      const raw = url.searchParams.get('period');
      const value = raw && monthPattern.test(raw) ? raw : currentMonth();
      url.searchParams.set('period', value);
      url.searchParams.set('scope', 'active');
      history.replaceState(history.state, '', url);
      setPeriod(value);
      select(null);
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  function change(value: string) {
    const next = monthPattern.test(value) ? value : currentMonth();
    const url = new URL(location.href);
    url.searchParams.set('period', next);
    if (url.href !== location.href) {
      history.pushState(null, '', url);
      setResult(undefined);
    }
    setPeriod(next);
    select(null);
  }
  const key = JSON.stringify([token, period, refresh]);
  useEffect(() => {
    if (!token || !period) return;
    const abort = new AbortController();
    const live = () => !abort.signal.aborted && readBrowserSession() === token;
    async function load() {
      try {
        const res = await fetch(
          api + '/api/v1/admin/finance/usage-preview?' + new URLSearchParams({ period }),
          { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: abort.signal }
        );
        const body = await res.json().catch(() => ({}));
        if (!live()) return;
        if (res.status === 401) {
          logoutRef.current();
          return;
        }
        if (!res.ok) {
          setResult({
            key,
            status: res.status,
            ref: body.meta?.correlation_id?.match?.(/^[\da-f-]{36}$/i)?.[0],
          });
          return;
        }
        if (!checkUsage(body.data, period)) throw new Error('Invalid usage response');
        setResult({ key, data: body.data });
      } catch {
        if (live()) setResult({ key, status: 503 });
      }
    }
    void load();
    return () => abort.abort();
  }, [key, period, token]);
  const active = result?.key === key ? result : undefined;
  const data = active?.data;
  const denied = active?.status === 403;
  const ended = !token && !isHydrating;
  const loading = !active && !ended;
  const retry = () => setRefresh((v) => v + 1);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active?.status || ended) errorRef.current?.focus();
  }, [active?.status, ended]);
  return (
    <section className="mx-auto grid w-full max-w-6xl gap-5 p-4 text-(--text-primary) sm:p-7">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-(--border-subtle) pb-4 sm:gap-x-5">
        <h1 className="mr-auto text-3xl font-bold">Tài chính</h1>
        <input
          type="month"
          aria-label="Tháng"
          min="2000-01"
          max="9999-12"
          value={period}
          disabled={denied || ended}
          onChange={(e) => change(e.target.value)}
          className="rounded-lg border border-(--border-strong) bg-(--bg-card) px-3 py-2"
        />
        <span className="text-sm font-medium">Shop hoạt động</span>
        <span className="text-xs text-(--text-secondary)">{zone}</span>
        <div className="flex items-center gap-2">
          <time className="text-sm tabular-nums" dateTime={data?.observed_at}>
            {data ? time.format(new Date(data.observed_at)) : '—'}
          </time>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading || ended || denied}
            aria-label="Làm mới kỳ"
            onClick={retry}
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </header>
      {ended || active?.status ? (
        <div
          ref={errorRef}
          tabIndex={-1}
          role="alert"
          className="modern-card grid justify-items-start gap-3 p-6"
        >
          <strong>
            {ended
              ? 'Phiên đã kết thúc'
              : denied
                ? 'Chưa có quyền xem tài chính'
                : 'Chưa tải được mức sử dụng'}
          </strong>
          {active?.ref && <code>{active.ref}</code>}
          {ended ? (
            <Link
              href="/"
              prefetch={false}
              className="btn-primary"
              onClick={(event) => {
                if (session !== readBrowserSession()) {
                  event.preventDefault();
                  window.location.assign('/');
                }
              }}
            >
              Đăng nhập
            </Link>
          ) : (
            <button type="button" className="btn-primary" onClick={retry}>
              {denied ? 'Kiểm tra quyền' : 'Tải lại kỳ'}
            </button>
          )}
        </div>
      ) : (
        <motion.div
          className="grid gap-5"
          initial={reduced ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reduced ? 0 : 0.2, ease: 'easeOut' }}
          aria-busy={loading}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-xl font-semibold">Mức sử dụng đã ghi nhận</h2>
            <span role="status" className="text-sm text-(--text-secondary)">
              {loading ? 'Đang tải kỳ' : number.format(data!.net_units) + ' đơn vị ròng'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:gap-4">
            {kinds.map(({ key: k, label, Icon }) => (
              <button
                key={k}
                type="button"
                aria-pressed={selected === k}
                disabled={!data?.total_lines}
                onClick={() => {
                  select(selected === k ? null : k);
                  document.getElementById('usage-lines')?.focus();
                }}
                className="modern-card grid min-w-0 gap-2 p-3 text-left aria-pressed:border-(--primary) sm:p-5"
              >
                <Icon size={19} className="text-(--primary)" />
                <span className="text-sm">{label}</span>
                <strong
                  className={
                    'text-3xl tabular-nums ' +
                    (loading ? 'w-14 rounded bg-(--bg-subtle) text-transparent' : '')
                  }
                >
                  {data ? number.format(data[k]) : '—'}
                </strong>
              </button>
            ))}
          </div>
          {data?.coverage === 'EMPTY' && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-(--primary-subtle) p-4"
              role="status"
            >
              Chưa có dòng sử dụng trong kỳ
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  const [y, m] = period.split('-').map(Number);
                  change(new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7));
                }}
              >
                Xem tháng trước
              </button>
            </div>
          )}
          <section id="usage-lines" tabIndex={-1} className="modern-card min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
              <h2 className="text-lg font-semibold">Phí sử dụng theo bảng giá</h2>
              <div className="flex items-center gap-2 text-sm">
                {data && data.total_lines > 0 && (
                  <span className="tabular-nums text-(--text-secondary)">
                    {number.format(data.priced_lines)}/{number.format(data.total_lines)} dòng
                  </span>
                )}
                <span className="rounded-full bg-(--primary-subtle) px-3 py-1 font-medium text-(--primary-hover)">
                  {data ? labels[data.coverage] : '—'}
                </span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-(--bg-subtle) text-(--text-secondary)">
                  <tr>
                    {['Loại dòng', 'Số dòng', 'Giá trị'].map((s, i) => (
                      <th
                        key={s}
                        scope="col"
                        className={'px-4 py-2 ' + (i ? 'text-right' : 'text-left')}
                      >
                        {s}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {kinds
                    .filter((row) => !selected || selected === row.key)
                    .map((row) => (
                      <tr key={row.key} className="border-b border-(--border-subtle)">
                        <th scope="row" className="p-3 pl-4 text-left font-normal">
                          {row.label}
                        </th>
                        <td className="p-3 text-right">
                          {data ? number.format(data[row.key]) : '—'}
                        </td>
                        <td className="whitespace-nowrap p-3 pr-4 text-right">
                          {money(data?.[row.amount] ?? null)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 p-4">
              <span className="text-sm text-(--text-secondary)">
                Thiếu giá · {data ? number.format(data.unpriced_lines) : '—'}
              </span>
              <span className="flex items-baseline gap-3">
                Phí ròng{' '}
                <strong className="text-xl tabular-nums text-(--text-primary)">
                  {money(data?.net_usage_vnd ?? null)}
                </strong>
              </span>
            </div>
          </section>
          <div className="flex flex-wrap items-center gap-2 text-sm text-(--text-secondary)">
            <Layers size={16} />
            Chưa xác định độ bao phủ kiểm toán
          </div>
          <section className="modern-card grid gap-3 p-4 sm:p-5">
            <div className="flex flex-wrap justify-between gap-2">
              <h2 className="text-lg font-semibold">Hạch toán</h2>
              <span className="text-sm text-(--text-secondary)">Chưa có nguồn hạch toán</span>
            </div>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {['Doanh thu gộp', 'Điều chỉnh', 'Doanh thu ròng', 'Chi phí', 'Lợi nhuận gộp'].map(
                (s) => (
                  <div key={s}>
                    <dt className="text-sm">{s}</dt>
                    <dd aria-label="Chưa có số liệu" className="font-semibold">
                      —
                    </dd>
                  </div>
                )
              )}
            </dl>
          </section>
        </motion.div>
      )}
      {token && !denied && (
        <div className="grid justify-items-start gap-3">
          <button
            type="button"
            className="btn-secondary"
            aria-expanded={showRenewals}
            onClick={() => setShowRenewals((open) => !open)}
          >
            Đối soát giao dịch gia hạn
          </button>
          {showRenewals && <RenewalRefundQueue key={token} token={token} />}
        </div>
      )}
    </section>
  );
}
