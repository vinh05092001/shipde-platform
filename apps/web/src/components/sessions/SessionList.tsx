import React, { useState } from 'react';
import { Loader2, LogOut, Monitor, Smartphone, Tablet } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { StatusBadge } from '@/components/ui/StatusBadge';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from '@/components/ui/table';
import type { SessionItem } from './SessionsTab';

function deviceIcon(session: SessionItem) {
  const text = `${session.device_model ?? ''} ${session.user_agent ?? ''}`.toLowerCase();
  if (/ipad|tablet|máy tính bảng/.test(text)) {
    return Tablet;
  }
  if (/android|mobile|phone|điện thoại/.test(text)) {
    return Smartphone;
  }
  return Monitor;
}

const sessionDateFormat = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Chưa rõ' : sessionDateFormat.format(date);
}

/** A readable browser and system from a stored user agent, or null when there is none. */
export function describeUserAgent(userAgent: string | null | undefined): string | null {
  const ua = (userAgent || '').trim();
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\/|CriOS/.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const system = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  if (browser && system) return `${browser} trên ${system}`;
  return browser || system;
}

/**
 * QA 09/12: the name shown for a session. The API stores a device model or user agent only for
 * some sign-ins; web logins carry the generic ids "web-session"/"web-remember", which are not
 * shown raw.
 */
export function sessionLabel(session: {
  device_model: string | null;
  user_agent: string | null;
  device_id: string;
}): string {
  const model = session.device_model?.trim();
  if (model && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(model)) {
    if (!/^[\w.-]+\/\d/.test(model)) return model;
    const browser = describeUserAgent(model);
    if (browser) return browser;
  }
  const fromAgent = describeUserAgent(session.user_agent);
  if (fromAgent) return fromAgent;
  if (session.device_id === 'web-remember') return 'Trình duyệt web (ghi nhớ đăng nhập)';
  if (!session.device_id || session.device_id === 'web-session') return 'Trình duyệt web';
  return 'Thiết bị chưa xác định';
}

const statusLabels: Record<SessionItem['status'], string> = {
  ACTIVE: 'Đang hoạt động',
  INACTIVE: 'Không hoạt động',
  EXPIRED: 'Đã hết hạn',
  REVOKED: 'Đã thu hồi',
};

export function formatDisplayIp(ip: string | undefined | null): string | null {
  if (!ip) return null;
  // If it's a 64-character hex hash, omit from user display to avoid confusion and PII disclosure (Finding 2 / Finding 9)
  if (/^[a-f0-9]{64}$/i.test(ip.trim())) {
    return null;
  }
  return ip;
}

export function DeviceName({ session }: { session: SessionItem }) {
  const label = sessionLabel(session);
  const browser = describeUserAgent(session.user_agent);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-(--bg-stripe) text-(--text-secondary)">
        {React.createElement(deviceIcon(session), { 'aria-hidden': true, size: 18 })}
      </span>
      <div className="min-w-0">
        <span className="block truncate font-semibold" title={label}>
          {label}
        </span>
        {browser && browser !== label && (
          <span className="block truncate text-meta text-(--text-secondary)">{browser}</span>
        )}
      </div>
    </div>
  );
}

export function RemoteSessions({
  sessions,
  busy,
  revokingId,
  onRevoke,
  onRefresh,
}: {
  sessions: SessionItem[];
  busy: boolean;
  revokingId: string | null;
  onRevoke: (session: SessionItem) => void;
  onRefresh: () => void;
}) {
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const reset = () => {
    setStatus('');
    setQuery('');
  };
  const filtered = sessions.filter(
    (s) =>
      (!status || s.status === status) &&
      [sessionLabel(s), describeUserAgent(s.user_agent), formatDisplayIp(s.ip_address)].some(
        (value) => value?.toLocaleLowerCase('vi').includes(query.trim().toLocaleLowerCase('vi'))
      )
  );
  const [today] = useState(() => new Date().toDateString());
  const groups: Record<string, SessionItem[]> = { 'Hôm nay': [], 'Trước đó': [] };
  for (const session of filtered) {
    groups[new Date(session.last_active_at).toDateString() === today ? 'Hôm nay' : 'Trước đó'].push(
      session
    );
  }
  const noActive = !sessions.some((s) => s.status === 'ACTIVE');
  return (
    <>
      {sessions.length > 0 && (
        <FilterBar
          label="Lọc phiên trên thiết bị khác"
          idPrefix="sessions-filter"
          fields={[
            {
              id: 'status',
              kind: 'segments',
              label: 'Trạng thái',
              value: status,
              options: [
                { value: '', label: 'Tất cả', count: sessions.length },
                ...Object.entries(statusLabels).map(([value, label]) => ({
                  value,
                  label,
                  count: sessions.filter((s) => s.status === value).length,
                })),
              ],
            },
            {
              id: 'query',
              kind: 'search',
              label: 'Tìm thiết bị',
              placeholder: 'Tên thiết bị, trình duyệt hoặc địa chỉ IP',
              value: query,
            },
          ]}
          onChange={(id, value) => (id === 'status' ? setStatus(value) : setQuery(value))}
          onClear={reset}
        />
      )}
      <SectionCard
        title="Các thiết bị khác"
        description="Các phiên được nhóm theo ngày hoạt động gần nhất."
        flush
      >
        {noActive && !status && !query && (
          <EmptyState
            variant="plain"
            kind="all-clear"
            testId="empty-remote-sessions"
            title={
              sessions.length
                ? 'Không có phiên khác đang hoạt động'
                : 'Không có thiết bị đăng nhập nào khác'
            }
            description={
              sessions.length
                ? 'Các phiên trước đây vẫn hiển thị bên dưới.'
                : 'Phiên mới sẽ xuất hiện khi bạn đăng nhập từ thiết bị khác.'
            }
            action={
              <button type="button" className="btn-secondary" onClick={onRefresh} disabled={busy}>
                Làm mới
              </button>
            }
          />
        )}
        {filtered.length === 0 && (status || query) && (
          <EmptyState
            variant="plain"
            kind="filtered"
            description="Hãy xóa bộ lọc để xem lại các phiên trên thiết bị khác."
            action={
              <button type="button" className="btn-secondary" onClick={reset}>
                Xóa lọc
              </button>
            }
          />
        )}
        {filtered.length > 0 && (
          <Table aria-label="Phiên trên thiết bị khác" className="block md:table md:table-fixed">
            <TableHeader className="hidden md:table-header-group">
              <TableRow>
                <TableHead className="w-1/4">Thiết bị</TableHead>
                <TableHead>Địa chỉ IP</TableHead>
                <TableHead>Đăng nhập</TableHead>
                <TableHead>Hoạt động gần nhất</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead className="w-16">
                  <span className="sr-only">Thao tác</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            {Object.entries(groups)
              .filter(([, rows]) => rows.length)
              .map(([group, rows]) => (
                <TableBody key={group} className="block md:table-row-group">
                  <TableRow className="block md:table-row">
                    <th
                      scope="rowgroup"
                      colSpan={6}
                      className="block bg-(--bg-stripe) px-4 py-2 text-left text-meta font-medium text-(--text-secondary) md:table-cell"
                    >
                      {group}
                    </th>
                  </TableRow>
                  {rows.map((s) => (
                    <TableRow
                      key={s.session_id}
                      className="grid grid-cols-2 items-center gap-2 p-4 md:table-row"
                    >
                      <TableCell className="col-span-2 min-w-0 max-md:p-0">
                        <DeviceName session={s} />
                      </TableCell>
                      <TableCell className="col-span-2 min-w-0 max-md:p-0">
                        <span className="md:hidden">Địa chỉ IP · </span>
                        <span className="break-all font-mono text-meta">
                          {formatDisplayIp(s.ip_address) ?? '—'}
                        </span>
                      </TableCell>
                      <TableCell className="tabular-nums max-md:p-0">
                        <span className="block text-meta text-(--text-secondary) md:hidden">
                          Đăng nhập
                        </span>
                        {formatDate(s.created_at)}
                      </TableCell>
                      <TableCell className="tabular-nums max-md:p-0">
                        <span className="block text-meta text-(--text-secondary) md:hidden">
                          Hoạt động gần nhất
                        </span>
                        {formatDate(s.last_active_at)}
                      </TableCell>
                      <TableCell className="max-md:p-0">
                        {statusLabels[s.status] ? (
                          <StatusBadge
                            tone={s.status === 'ACTIVE' ? 'ok' : 'neutral'}
                            label={statusLabels[s.status]}
                          />
                        ) : (
                          <>
                            <span>Chưa xác định</span>
                            <small className="block font-mono text-(--text-muted)">
                              {s.status}
                            </small>
                          </>
                        )}
                      </TableCell>
                      <TableCell className="text-right max-md:p-0">
                        {s.status === 'ACTIVE' && (
                          <button
                            type="button"
                            data-testid={`revoke-btn-${s.session_id}`}
                            disabled={busy}
                            className="btn-danger justify-center"
                            aria-label={
                              revokingId === s.session_id
                                ? 'Đang thu hồi...'
                                : `Thu hồi phiên (${sessionLabel(s)})`
                            }
                            title="Thu hồi phiên"
                            onClick={() => onRevoke(s)}
                          >
                            {revokingId === s.session_id ? (
                              <Loader2 aria-hidden="true" size={16} className="animate-spin" />
                            ) : (
                              <LogOut aria-hidden="true" size={16} />
                            )}
                          </button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              ))}
          </Table>
        )}
      </SectionCard>
    </>
  );
}
