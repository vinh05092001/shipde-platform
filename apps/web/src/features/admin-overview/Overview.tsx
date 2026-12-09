'use client';

import { useEffect, useState } from 'react';
import type { AdminOverview } from '@shipde/contracts';
import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { userRoleLabel } from '@/features/user-list/user-list-query';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const number = new Intl.NumberFormat('vi-VN');
const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
const roleName = (role: string) =>
  role === 'PLATFORM_ADMIN' ? 'Quản trị nền tảng' : userRoleLabel(role);
function statusName(status: string) {
  switch (status.toLowerCase()) {
    case 'active':
      return 'Đang hoạt động';
    case 'inactive':
      return 'Ngừng hoạt động';
    case 'restricted':
      return 'Hạn chế';
    case 'suspended':
      return 'Tạm khóa';
    case 'closed':
      return 'Đã đóng';
    default:
      return status;
  }
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isCount = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const counts = (v: unknown) => isRecord(v) && Object.values(v).every(isCount);
function valid(v: unknown): v is AdminOverview {
  return (
    isRecord(v) &&
    counts(v.shops_by_status) &&
    counts(v.users_by_role) &&
    Array.isArray(v.registrations) &&
    v.registrations.length > 0 &&
    v.registrations.every(
      (r) =>
        isRecord(r) &&
        typeof r.start === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(r.start) &&
        isCount(r.count)
    ) &&
    Array.isArray(v.shops) &&
    v.shops.length <= 10 &&
    v.shops.every(
      (s) =>
        isRecord(s) &&
        typeof s.id === 'string' &&
        typeof s.name === 'string' &&
        counts(s.users_by_role)
    ) &&
    (v.next_after === null || typeof v.next_after === 'string')
  );
}

function breakdown(values: Record<string, number>, label: (key: string) => string) {
  return Object.entries(values)
    .map(([key, value]) => `${label(key)} · ${number.format(value)}`)
    .join(' / ');
}

type Result = { query: string; data: AdminOverview | null };

export function Overview({ token }: { token: string }) {
  const [days, setDays] = useState(30);
  const [group, setGroup] = useState('week');
  const [after, setAfter] = useState('');
  const [attempt, retry] = useState(0);
  const { logout } = useAuth();
  const [denied, setDenied] = useState<401 | 403 | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [to] = useState(() => localDay.format(new Date()));
  const from = new Date(Date.parse(to) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const query = new URLSearchParams({ from, to, group, ...(after && { after }) }).toString();
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const res = await fetch(`${API}/api/v1/admin/overview?${query}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) {
          setDenied(res.status);
          return;
        }
        const data: unknown = res.ok ? (await res.json()).data : null;
        if (!controller.signal.aborted) setResult({ query, data: valid(data) ? data : null });
      } catch {
        if (!controller.signal.aborted) setResult({ query, data: null });
      }
    }
    void read();
    return () => controller.abort();
  }, [query, token, attempt]);

  const data = result?.query === query ? result.data : undefined;
  const pending = data === undefined;
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <h1 className="text-2xl font-semibold">Tổng quan nền tảng</h1>
      {denied ? (
        <div role="alert">
          <p>
            {denied === 401
              ? 'Phiên đăng nhập đã hết hạn.'
              : 'Bạn không có quyền xem tổng quan nền tảng.'}
          </p>
          <Link
            className="underline"
            href="/"
            onClick={() => {
              if (denied === 401 && storedToken() === token) logout();
            }}
          >
            {denied === 401 ? 'Đăng nhập lại' : 'Về trang chính'}
          </Link>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-4">
            <label className="grid gap-1">
              Kỳ đăng ký
              <select
                value={days}
                onChange={(e) => {
                  setDays(Number(e.target.value));
                  setAfter('');
                }}
              >
                {[7, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} ngày gần nhất
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              Nhóm theo
              <select
                value={group}
                onChange={(e) => {
                  setGroup(e.target.value);
                  setAfter('');
                }}
              >
                <option value="day">Ngày</option>
                <option value="week">Tuần</option>
                <option value="month">Tháng</option>
              </select>
            </label>
          </div>
          {pending ? (
            <p role="status" className="modern-card p-5 motion-safe:animate-pulse">
              Đang tải tổng quan…
            </p>
          ) : !data ? (
            <div className="space-y-3" role="alert">
              <p>Không tải được số liệu. Kiểm tra kết nối rồi thử lại.</p>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setResult(null);
                  retry((n) => n + 1);
                }}
              >
                Tải lại số liệu
              </button>
            </div>
          ) : (
            <>
              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  [
                    'Cửa hàng đã đăng ký',
                    number.format(sum(data.shops_by_status)),
                    breakdown(data.shops_by_status, statusName),
                  ],
                  [
                    'Tài khoản',
                    number.format(sum(data.users_by_role)),
                    breakdown(data.users_by_role, roleName),
                  ],
                  [
                    'Cửa hàng mới',
                    number.format(data.registrations.reduce((n, r) => n + r.count, 0)),
                    `${days} ngày gần nhất`,
                  ],
                  ['Doanh thu', 'Chưa có nguồn hạch toán', ''],
                ].map(([title, value, note]) => (
                  <div key={title} className="modern-card space-y-2 p-4">
                    <dt>{title}</dt>
                    <dd className="text-xl font-semibold tabular-nums">{value}</dd>
                    {note && <dd className="text-sm text-(--text-secondary)">{note}</dd>}
                  </div>
                ))}
              </dl>
              <details className="modern-card p-4">
                <summary className="cursor-pointer font-medium">Chi tiết đăng ký theo kỳ</summary>
                <table className="mt-3 w-full text-sm tabular-nums">
                  <thead>
                    <tr>
                      <th scope="col" className="text-left">
                        Ngày đầu kỳ
                      </th>
                      <th scope="col" className="text-right">
                        Cửa hàng mới
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.registrations.map((r) => (
                      <tr key={r.start}>
                        <td>{r.start.split('-').reverse().join('/')}</td>
                        <td className="text-right">{number.format(r.count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
              <section className="space-y-3">
                <h2 className="text-lg font-semibold">Tài khoản theo cửa hàng</h2>
                {data.shops.length ? (
                  <table className="w-full table-fixed text-left text-sm">
                    <thead>
                      <tr>
                        <th scope="col">Cửa hàng</th>
                        <th scope="col">Tài khoản theo vai trò</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.shops.map((shop) => (
                        <tr key={shop.id} className="border-b border-(--border-subtle)">
                          <th scope="row" className="wrap-anywhere py-3 pr-3 font-medium">
                            {shop.name}
                          </th>
                          <td className="tabular-nums">
                            {breakdown(shop.users_by_role, roleName) || 'Chưa có tài khoản'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p>{after ? 'Hết danh sách cửa hàng.' : 'Chưa có cửa hàng đăng ký.'}</p>
                )}
                <div className="flex gap-2">
                  {after && (
                    <button type="button" className="btn-secondary" onClick={() => setAfter('')}>
                      Về trang đầu
                    </button>
                  )}
                  {data.next_after && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setAfter(data.next_after!)}
                    >
                      Trang tiếp
                    </button>
                  )}
                </div>
              </section>
            </>
          )}
        </>
      )}
    </main>
  );
}
