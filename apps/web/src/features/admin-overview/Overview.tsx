'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import type { AdminOverview } from '@shipde/contracts';
import { LayoutDashboard } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { OverviewFigures, RoleCounts } from './OverviewFigures';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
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
  return (
    <main className="console-page space-y-4 md:px-6!">
      <PageHeader
        icon={LayoutDashboard}
        title="Tổng quan nền tảng"
        description="Theo dõi lượt đăng ký và số tài khoản theo cửa hàng."
        filters={
          !denied && (
            <FilterBar
              idPrefix="overview"
              label="Lọc kỳ đăng ký"
              className="w-full md:ml-auto md:max-w-sm"
              fields={[
                {
                  id: 'days',
                  kind: 'select',
                  label: 'Kỳ đăng ký',
                  allLabel: '30 ngày gần nhất',
                  value: days === 30 ? '' : String(days),
                  options: [
                    { value: '7', label: '7 ngày gần nhất' },
                    { value: '90', label: '90 ngày gần nhất' },
                  ],
                },
                {
                  id: 'group',
                  kind: 'select',
                  label: 'Nhóm theo',
                  allLabel: 'Tuần',
                  value: group === 'week' ? '' : group,
                  options: [
                    { value: 'day', label: 'Ngày' },
                    { value: 'month', label: 'Tháng' },
                  ],
                },
              ]}
              onChange={(id, value) => {
                if (id === 'days') setDays(Number(value || 30));
                else setGroup(value || 'week');
                setAfter('');
              }}
              onClear={() => {
                setDays(30);
                setGroup('week');
                setAfter('');
              }}
            />
          )
        }
      />
      {denied ? (
        <div role="alert">
          <EmptyState
            kind="forbidden"
            title={
              denied === 401
                ? 'Phiên đăng nhập đã hết hạn.'
                : 'Bạn không có quyền xem tổng quan nền tảng.'
            }
            description="Đăng nhập bằng tài khoản quản trị nền tảng để xem số liệu."
            action={
              <Link
                className="btn-secondary"
                href="/"
                onClick={() => {
                  if (denied === 401 && storedToken() === token) logout();
                }}
              >
                {denied === 401 ? 'Đăng nhập lại' : 'Về trang chính'}
              </Link>
            }
          />
        </div>
      ) : data === undefined ? (
        <p role="status" className="modern-card p-5 motion-safe:animate-pulse">
          Đang tải tổng quan…
        </p>
      ) : !data ? (
        <EmptyState
          kind="error"
          title="Không tải được số liệu"
          description="Kiểm tra kết nối rồi thử lại."
          action={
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
          }
        />
      ) : (
        <>
          <OverviewFigures data={data} days={days} />
          <SectionCard
            title="Tài khoản theo cửa hàng"
            description="Số tài khoản của từng vai trò trong mỗi cửa hàng."
            flush
          >
            {data.shops.length ? (
              <Table aria-label="Tài khoản theo cửa hàng" className="table-fixed text-left">
                <TableHeader className="max-sm:sr-only">
                  <TableRow>
                    <TableHead scope="col">Cửa hàng</TableHead>
                    <TableHead scope="col">Tài khoản theo vai trò</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="max-sm:block">
                  {data.shops.map((shop) => (
                    <TableRow key={shop.id} className="max-sm:block max-sm:px-4 max-sm:py-3">
                      <th
                        scope="row"
                        className="wrap-anywhere px-4 py-3 text-left font-semibold max-sm:block max-sm:p-0"
                      >
                        {shop.name}
                      </th>
                      <TableCell className="max-sm:mt-1 max-sm:block max-sm:p-0">
                        <RoleCounts counts={shop.users_by_role} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <EmptyState
                variant="plain"
                title={after ? 'Hết danh sách cửa hàng.' : 'Chưa có cửa hàng đăng ký.'}
                description={
                  after
                    ? 'Quay về trang đầu để xem lại các cửa hàng.'
                    : 'Khi có cửa hàng đăng ký, số tài khoản theo vai trò sẽ xuất hiện ở đây.'
                }
                action={
                  !after && (
                    <Link href="/admin/shops" className="btn-secondary">
                      Mở danh sách cửa hàng
                    </Link>
                  )
                }
              />
            )}
            {(after || data.next_after) && (
              <div className="flex justify-end gap-2 border-t border-(--border-subtle) px-4 py-3">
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
            )}
          </SectionCard>
        </>
      )}
    </main>
  );
}
