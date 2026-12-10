import { useState } from 'react';
import type { AdminOverview } from '@shipde/contracts';
import { Banknote, Store, TrendingUp, Users } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { LIFECYCLE_LABEL, stateOf } from '@/features/shop-lifecycle/lifecycle';
import { userRoleLabel } from '@/features/user-list/user-list-query';

const number = new Intl.NumberFormat('vi-VN');
const dateLabel = (day: string) => day.split('-').reverse().join('/');
const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
const statusTone: Record<keyof typeof LIFECYCLE_LABEL, StatusTone> = {
  ACTIVE: 'ok',
  RESTRICTED: 'warn',
  SUSPENDED: 'risk',
  CLOSED: 'risk',
};

function UnknownCode({ code }: { code: string }) {
  return <small className="wrap-anywhere font-mono text-(--text-muted)">{code}</small>;
}

export function RoleCounts({ counts }: { counts: Record<string, number> }) {
  if (!Object.keys(counts).length) return <span>Chưa có tài khoản</span>;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {Object.entries(counts).map(([role, value]) => {
        const label =
          role === 'OWNER'
            ? 'Chủ cửa hàng'
            : role === 'PLATFORM_ADMIN'
              ? 'Quản trị nền tảng'
              : userRoleLabel(role);
        return (
          <li key={role}>
            {label === role ? (
              <>
                Vai trò khác <UnknownCode code={role} />
              </>
            ) : (
              label
            )}
            {' · '}
            <strong className="tabular-nums">{number.format(value)}</strong>
          </li>
        );
      })}
    </ul>
  );
}

export function OverviewFigures({ data, days }: { data: AdminOverview; days: number }) {
  const shops = total(data.shops_by_status);
  const users = total(data.users_by_role);
  const newShops = data.registrations.reduce((n, r) => n + r.count, 0);
  const max = Math.max(...data.registrations.map((r) => r.count));
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Cửa hàng đã đăng ký"
          value={number.format(shops)}
          valueTestId="overview-shops"
          icon={Store}
          tone={shops ? 'brand' : 'neutral'}
        />
        <StatCard
          label="Tài khoản"
          value={number.format(users)}
          valueTestId="overview-users"
          icon={Users}
          tone={users ? 'info' : 'neutral'}
        />
        <StatCard
          label="Cửa hàng mới"
          value={number.format(newShops)}
          hint={`${days} ngày gần nhất`}
          icon={TrendingUp}
          tone={newShops ? 'ok' : 'neutral'}
        />
        <StatCard
          label="Doanh thu"
          value={<span className="text-(--text-muted)">—</span>}
          hint="Chưa có nguồn hạch toán"
          icon={Banknote}
        />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <SectionCard
          title="Đăng ký theo kỳ"
          description="Số cửa hàng mới theo ngày đầu mỗi kỳ."
          actions={
            <button
              type="button"
              className="btn-secondary"
              aria-expanded={expanded}
              aria-controls="registration-periods"
              onClick={() => setExpanded(!expanded)}
            >
              Chi tiết đăng ký theo kỳ
            </button>
          }
        >
          <p className="mb-1 text-meta text-(--text-muted)">
            Cao nhất · {number.format(max)} cửa hàng
          </p>
          <svg
            role="img"
            aria-label={`Biểu đồ đăng ký theo kỳ, cao nhất ${number.format(max)} cửa hàng`}
            className="block h-24 w-full border-b border-(--border-strong) text-(--status-info-text)"
            viewBox={`0 0 ${data.registrations.length * 10} 100`}
            preserveAspectRatio="none"
          >
            {data.registrations.map(({ start, count }, i) => {
              const height = max ? (100 * count) / max : 0;
              return (
                <rect
                  key={start}
                  x={i * 10 + 2}
                  y={100 - height}
                  width={6}
                  height={height}
                  fill="currentColor"
                >
                  <title>
                    {dateLabel(start)} · {number.format(count)} cửa hàng
                  </title>
                </rect>
              );
            })}
          </svg>
          <div className="mt-1 flex justify-between text-meta tabular-nums text-(--text-muted)">
            <span>{dateLabel(data.registrations[0].start)}</span>
            {data.registrations.length > 1 && (
              <span>{dateLabel(data.registrations[data.registrations.length - 1].start)}</span>
            )}
          </div>
          <div id="registration-periods" hidden={!expanded} className="mt-3 max-h-64 overflow-auto">
            <Table aria-label="Chi tiết đăng ký theo kỳ">
              <TableHeader className="max-sm:sr-only">
                <TableRow>
                  <TableHead scope="col">Ngày đầu kỳ</TableHead>
                  <TableHead scope="col" className="text-right">
                    Cửa hàng mới
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="max-sm:block">
                {data.registrations.map(({ start, count }) => (
                  <TableRow key={start} className="max-sm:block max-sm:px-4 max-sm:py-3">
                    <th
                      scope="row"
                      className="px-4 py-3 text-left font-medium tabular-nums max-sm:block max-sm:p-0"
                    >
                      {dateLabel(start)}
                    </th>
                    <TableCell className="text-right tabular-nums max-sm:block max-sm:p-0 max-sm:text-left">
                      <span aria-hidden="true" className="text-(--text-muted) sm:hidden">
                        Cửa hàng mới ·{' '}
                      </span>
                      {number.format(count)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </SectionCard>
        <SectionCard
          title="Phân bổ trên nền tảng"
          description="Tất cả cửa hàng và tài khoản, kể cả tài khoản chưa thuộc cửa hàng."
        >
          <h3 className="mb-2 text-sm font-semibold">Trạng thái cửa hàng</h3>
          {Object.keys(data.shops_by_status).length ? (
            <ul className="flex flex-wrap gap-2">
              {Object.entries(data.shops_by_status).map(([raw, count]) => {
                const state = stateOf(null, raw);
                const inactive = raw.toLowerCase() === 'inactive';
                const label = state
                  ? LIFECYCLE_LABEL[state]
                  : inactive
                    ? 'Ngừng hoạt động'
                    : 'Trạng thái khác';
                return (
                  <li key={raw}>
                    <StatusBadge
                      tone={state ? statusTone[state] : 'neutral'}
                      label={`${label} · ${number.format(count)}`}
                    />{' '}
                    {!state && !inactive && <UnknownCode code={raw} />}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-(--text-muted)">Chưa có cửa hàng</p>
          )}
          <h3 className="mb-2 mt-4 border-t border-(--border-subtle) pt-3 text-sm font-semibold">
            Vai trò tài khoản
          </h3>
          <RoleCounts counts={data.users_by_role} />
        </SectionCard>
      </div>
    </>
  );
}
