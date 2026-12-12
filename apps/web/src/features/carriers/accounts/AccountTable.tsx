'use client';

import React, { useRef, useState } from 'react';
import { Activity, Clock3, Ellipsis, SearchX, Truck } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { credentialExpiryLabel, credentialStateLabel } from '@/features/carriers/credential';
import { SupportConnectionLabel } from './SupportConnectionLabel';
import type { CarrierAccountSummary } from './api';
import { ENVIRONMENT_LABEL, STATUS_LABEL, statusLabel } from './form';
import { cellOf, type HealthState } from './health';

const tones: Record<string, StatusTone> = {
  DRAFT: 'neutral',
  TESTING: 'info',
  ACTIVE: 'ok',
  INVALID: 'risk',
  DEGRADED: 'warn',
  EXPIRED: 'risk',
  REVOKED: 'neutral',
};
const carrierNames: Record<string, string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};
const headers = [
  'Tài khoản',
  'Phạm vi và quyền',
  'Trạng thái',
  'Sức khỏe kết nối',
  'Thông tin xác thực',
  'Thao tác',
];
const cellClass = 'block min-w-0 py-1 align-middle @5xl:table-cell @5xl:px-2 @5xl:py-3';
const secondary = 'block truncate text-xs text-(--text-muted)';

function AccountRow({
  account: acc,
  health,
  visible,
  children,
}: {
  account: CarrierAccountSummary;
  health: HealthState;
  visible: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);

  const connection = cellOf(acc, health);
  const scope = acc.scope.warehouse_id ? 'Kho được chỉ định' : 'Toàn cửa hàng';
  const profile = acc.permission_profile === 'OBSERVE' ? 'Chỉ theo dõi' : 'Thao tác';
  const expiry = credentialExpiryLabel(acc.credential_expires_at);
  const credential = credentialStateLabel(acc.status);
  const carrier = carrierNames[acc.carrier_code] ?? acc.carrier_code;
  const manage = `Quản lý ${acc.alias}`;
  return (
    <tbody
      hidden={!visible}
      data-testid={`carrier-account-${acc.id}`}
      className={
        visible ? 'block border-t border-(--border-subtle) @5xl:table-row-group' : 'hidden'
      }
    >
      <tr className="relative grid gap-x-3 px-4 py-3 sm:grid-cols-2 @5xl:static @5xl:table-row">
        <td className={cellClass + ' pr-14 sm:col-span-2 @5xl:pr-2'}>
          <span
            title={`${carrier} · ${acc.alias}`}
            className="flex min-w-0 items-center gap-1 truncate font-semibold"
          >
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-(--bg-subtle) px-1.5 py-0.5 text-xs font-medium">
              <Truck size={14} aria-hidden="true" className="text-(--primary)" />
              {carrier}
            </span>
            <span className="truncate"> · {acc.alias}</span>
          </span>
          <span className={secondary}>{ENVIRONMENT_LABEL[acc.environment]}</span>
          <SupportConnectionLabel value={acc.connected_by_support} />
        </td>
        <td className={cellClass}>
          <span className="block truncate">{scope}</span>
          <dl className={secondary}>
            <dt className="sr-only">Quyền</dt>
            <dd>{profile}</dd>
          </dl>
        </td>
        <td className={cellClass}>
          <StatusBadge tone={tones[acc.status] ?? 'neutral'} label={statusLabel(acc.status)} />
        </td>
        <td className={cellClass} data-testid="account-health">
          <span className="sr-only">Sức khỏe kết nối</span>
          <StatusBadge
            status={connection.status}
            tone={connection.tone}
            label={connection.label}
            icon={Activity}
          />
          <span className={secondary} title={connection.lastSuccess}>
            {connection.lastSuccess}
          </span>
        </td>
        <td className={cellClass}>
          <span className="block truncate" title={credential}>
            {credential}
          </span>
          <span
            title={expiry}
            className="flex min-w-0 items-center gap-1 text-xs tabular-nums text-(--text-muted)"
          >
            <Clock3 size={12} aria-hidden="true" className="shrink-0" />
            {acc.credential_expires_at ? (
              <time className="truncate" dateTime={acc.credential_expires_at}>
                {expiry}
              </time>
            ) : (
              <span className="truncate">{expiry}</span>
            )}
          </span>
        </td>
        <td className={cellClass + ' absolute top-2 right-4 @5xl:static @5xl:text-right'}>
          <button
            type="button"
            title={manage}
            aria-label={manage}
            className="btn-secondary"
            aria-expanded={open}
            aria-controls={`account-controls-${acc.id}`}
            onClick={() => setOpen(!open)}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </button>
        </td>
      </tr>
      <tr
        hidden={!open}
        id={`account-controls-${acc.id}`}
        className={open ? 'block @5xl:table-row' : 'hidden'}
      >
        <td colSpan={6} className="block bg-(--bg-subtle) px-4 py-2 @5xl:table-cell">
          {children}
        </td>
      </tr>
    </tbody>
  );
}

export function AccountTable({
  accounts,
  health,
  renderControls,
}: {
  accounts: CarrierAccountSummary[];
  health: HealthState;
  renderControls: (account: CarrierAccountSummary) => React.ReactNode;
}) {
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [queryDraft, setQueryDraft] = useState('');
  const [environment, setEnvironment] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const clear = () => {
    setStatus('');
    setQuery('');
    setQueryDraft('');
    setEnvironment('');
    searchInput.current?.focus();
  };
  const matches = (acc: CarrierAccountSummary) =>
    (!status || acc.status === status) &&
    (!environment || acc.environment === environment) &&
    acc.alias.toLocaleLowerCase('vi').includes(query.toLocaleLowerCase('vi').trim());
  const anyMatches = accounts.some(matches);
  const counts = new Map<string, number>();
  for (const account of accounts) counts.set(account.status, (counts.get(account.status) ?? 0) + 1);
  return (
    <>
      <div
        className="flex flex-wrap items-center gap-1 border-b border-(--border-subtle) px-4"
        role="group"
        aria-label="Trạng thái trên trang này"
      >
        {[
          '',
          ...Object.keys(STATUS_LABEL).filter((code) => counts.has(code) || status === code),
        ].map((code) => (
          <button
            key={code}
            type="button"
            aria-pressed={status === code}
            onClick={() => setStatus(code)}
            className="inline-flex items-center gap-2 border-b-2 border-transparent px-2 py-2 text-sm text-(--text-secondary) aria-pressed:border-(--primary) aria-pressed:text-(--primary)"
          >
            {code ? statusLabel(code) : 'Tất cả'}{' '}
            <span className="rounded-full bg-(--bg-subtle) px-2 tabular-nums">
              {code ? (counts.get(code) ?? 0) : accounts.length}
            </span>
          </button>
        ))}
      </div>
      <div className="px-4 py-2">
        <FilterBar
          idPrefix="carrier-accounts"
          label="Lọc tài khoản trên trang này"
          fields={[
            {
              id: 'status',
              kind: 'select',
              label: 'Trạng thái',
              value: status,
              chipOnly: true,
              options: Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label })),
            },
            {
              id: 'alias',
              kind: 'search',
              label: 'Tên tài khoản',
              value: query,
              renderControl: (inputId) => (
                <input
                  ref={searchInput}
                  id={inputId}
                  name="alias"
                  type="text"
                  autoComplete="off"
                  className="modern-input h-10 w-full rounded-md px-3"
                  value={queryDraft}
                  onChange={(event) => setQueryDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    setQuery(queryDraft);
                  }}
                />
              ),
            },
            {
              id: 'environment',
              kind: 'select',
              label: 'Môi trường',
              value: environment,
              options: [
                { value: 'sandbox', label: ENVIRONMENT_LABEL.sandbox },
                { value: 'production', label: ENVIRONMENT_LABEL.production },
              ],
            },
          ]}
          onChange={(id, value) => {
            if (id === 'status') setStatus(value);
            else if (id === 'alias') {
              setQuery(value);
              setQueryDraft(value);
            } else setEnvironment(value);
          }}
          onClear={clear}
        />
      </div>
      <table
        aria-label="Danh sách tài khoản hãng"
        data-testid="accounts-list"
        className={anyMatches ? 'block w-full table-fixed text-left text-sm @5xl:table' : 'hidden'}
      >
        <thead className="sr-only bg-(--bg-subtle) text-xs text-(--text-muted) @5xl:not-sr-only @5xl:table-header-group">
          <tr>
            {headers.map((heading, i) => (
              <th
                key={heading}
                scope="col"
                className={`px-2 py-2 font-semibold ${i === headers.length - 1 ? 'w-16 text-right' : ''}`}
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        {accounts.map((account) => (
          <AccountRow key={account.id} account={account} health={health} visible={matches(account)}>
            {renderControls(account)}
          </AccountRow>
        ))}
      </table>
      {!anyMatches && (
        <EmptyState
          variant="plain"
          icon={SearchX}
          title="Không tìm thấy tài khoản"
          description="Thay đổi bộ lọc để xem tài khoản khác trên trang này."
          action={
            <button className="btn-secondary" type="button" onClick={clear}>
              Hiện tất cả tài khoản
            </button>
          }
        />
      )}
    </>
  );
}
