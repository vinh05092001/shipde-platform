'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { CalendarRange, CircleCheck, ListChecks } from 'lucide-react';
import type { SettlementPolicy } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { useAuth } from '@/context/AuthContext';
import { screenOwner } from '@/features/claim-policies/session-request';
import type { AccountName } from './account-names';
import { PAGE_SIZE } from './settlement-policies-api';
import { SettlementPolicyCreate } from './SettlementPolicyCreate';
import { SettlementPolicyRow } from './SettlementPolicyRow';
import { useSettlementPolicies, type NamesFailure } from './useSettlementPolicies';

/** Consecutive rows of one carrier account; the API orders by account, newest version first. */
function byAccount(items: SettlementPolicy[]) {
  const groups: { account: string; versions: SettlementPolicy[] }[] = [];
  for (const policy of items) {
    const last = groups.at(-1);
    if (last?.account === policy.carrier_account_id) last.versions.push(policy);
    else groups.push({ account: policy.carrier_account_id, versions: [policy] });
  }
  return groups;
}

/** Every account the screen knows: named ones, then ids on the page and the chosen one (D19). */
function knownAccounts(
  names: AccountName[] | null,
  items: SettlementPolicy[],
  chosen: string | null
) {
  const known = new Map((names ?? []).map((account) => [account.id, account.label]));
  for (const id of [...items.map((p) => p.carrier_account_id.toLowerCase()), chosen ?? ''])
    if (id && !known.has(id)) known.set(id, `Chưa có tên · …${id.slice(-6)}`);
  return known;
}

/** Explain the fallback without printing a full account ID. */
function namesFailureText({ forbidden }: NamesFailure) {
  return forbidden
    ? 'Bạn không có quyền xem danh sách tài khoản hãng. Các tài khoản chưa có tên được rút gọn.'
    : 'Không tải được danh sách tài khoản hãng. Các tài khoản chưa có tên được rút gọn. Tải lại trang để thử lại.';
}

/** SCR-RATE-01 settlement policy tab: version history and review actions (FEAT-SET-01 B1). */
export function SettlementPolicyList({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const [owner] = useState(() => screenOwner(token));
  const { user } = useAuth();
  const state = useSettlementPolicies(owner, onSessionInvalid);
  const { page, setPage, account, setAccount, names, namesFailure, retry, loading, data, error } =
    state;
  const { access, busy, outcome, review } = state;
  const items = data?.items ?? [];
  const accounts = knownAccounts(names, items, account);

  if (error?.kind === 'forbidden')
    return (
      <div role="alert" data-testid="state-forbidden">
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="forbidden"
            title="Bạn không có quyền xem nội dung này (403)"
            description={error.message}
            action={
              <Link href="/" className="btn-secondary">
                Về bảng điều khiển
              </Link>
            }
            details={
              error.correlationId ? <CorrelationId value={error.correlationId} /> : undefined
            }
          />
        </SectionCard>
      </div>
    );

  let body: React.ReactNode;
  if (loading) body = <LoadingPanel label="Đang tải chính sách đối soát" />;
  else if (error?.kind === 'replaced')
    body = (
      <div data-testid="state-session-replaced">
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="error"
            title="Phiên này đã được thay bằng một lần đăng nhập khác"
            description="Tải lại trang để tiếp tục."
          />
          <CorrelationId disclosure value={error.correlationId} />
        </SectionCard>
      </div>
    );
  else if (error)
    body = (
      <div data-testid="state-error">
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="error"
            title="Không tải được chính sách đối soát"
            description={error.message}
            action={
              <button type="button" className="btn-secondary" onClick={retry}>
                Thử lại
              </button>
            }
          />
          <CorrelationId disclosure value={error.correlationId} />
        </SectionCard>
      </div>
    );
  else if (items.length === 0)
    body = (
      <SectionCard testId="state-empty">
        <EmptyState
          variant="plain"
          kind={page > 1 || account ? 'filtered' : 'first-use'}
          title={
            page > 1
              ? 'Trang này không còn phiên bản nào'
              : 'Chưa có phiên bản chính sách đối soát nào'
          }
          description="Mỗi phiên bản ghi ngày đủ điều kiện, lịch chốt phiên, ngày nghỉ, thời gian chuyển tiền và nguồn hợp đồng của một tài khoản hãng."
          action={
            page > 1 ? (
              <button type="button" className="btn-secondary" onClick={() => setPage(page - 1)}>
                Về trang trước
              </button>
            ) : undefined
          }
        />
      </SectionCard>
    );
  else
    body = byAccount(items).map(({ account: group, versions }) => {
      const groupName = names?.find(({ id }) => id.toLowerCase() === group.toLowerCase())?.label;
      return (
        <SectionCard key={group} flush>
          <div
            data-testid={`account-${group}`}
            role="region"
            aria-labelledby={`settlement-account-${group}`}
            tabIndex={0}
            className="relative min-w-0 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-(--primary)"
          >
            <table
              role="table"
              className="modern-table block w-full text-sm md:table md:table-fixed"
            >
              <caption
                id={`settlement-account-${group}`}
                className="block p-3 text-left text-sm font-semibold md:table-caption"
              >
                Tài khoản hãng{' '}
                {groupName ? (
                  <span data-testid="account-name">{groupName}</span>
                ) : (
                  <span className="text-(--text-muted)">{accounts.get(group.toLowerCase())}</span>
                )}
              </caption>
              <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
                <tr role="row">
                  <th role="columnheader" scope="col">
                    Phiên bản
                  </th>
                  <th role="columnheader" scope="col">
                    Trạng thái
                  </th>
                  <th role="columnheader" scope="col">
                    Đủ điều kiện
                  </th>
                  <th role="columnheader" scope="col">
                    Chốt phiên
                  </th>
                  <th role="columnheader" scope="col">
                    Chuyển tiền
                  </th>
                  <th role="columnheader" scope="col">
                    Hiệu lực
                  </th>
                  <th role="columnheader" scope="col">
                    Thao tác
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="grid gap-2 p-2 md:table-row-group md:p-0">
                {versions.map((policy) => (
                  <SettlementPolicyRow
                    key={policy.id}
                    policy={policy}
                    access={access}
                    userId={user?.id ?? null}
                    busy={busy}
                    onReview={review}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      );
    });

  return (
    <div className="space-y-4">
      {access.author && (
        <SettlementPolicyCreate
          owner={owner}
          names={names}
          namesFailure={namesFailure}
          onSessionInvalid={onSessionInvalid}
          onWritten={retry}
        />
      )}
      <SectionCard>
        <FilterBar
          label="Lọc chính sách đối soát"
          idPrefix="settlement"
          fields={[
            {
              id: 'account-filter',
              label: 'Tài khoản hãng',
              kind: 'select',
              value: account ?? '',
              allLabel: 'Tất cả tài khoản',
              options: [...accounts].map(([value, label]) => ({ value, label })),
            },
          ]}
          onChange={(_, value) => setAccount(value || null)}
          onClear={() => setAccount(null)}
          showClear={false}
        />
        {namesFailure && (
          <div
            role="alert"
            data-testid="account-names-failed"
            className="mt-3 space-y-1 text-sm text-(--text-secondary)"
          >
            <p>{namesFailureText(namesFailure)}</p>
            <CorrelationId disclosure value={namesFailure.correlationId} />
          </div>
        )}
      </SectionCard>
      {!loading && !error && data && <SettlementSummary items={items} />}
      {outcome && (
        <section
          role={outcome.kind === 'done' ? 'status' : 'alert'}
          data-testid={`review-${outcome.kind}`}
          className="modern-card space-y-1 p-4 text-sm"
        >
          <p>{outcome.message}</p>
          <CorrelationId disclosure value={outcome.correlationId} />
        </section>
      )}
      {busy && (
        <p role="status" className="text-sm text-(--text-secondary)">
          Đang gửi thao tác…
        </p>
      )}
      {body}
      <nav aria-label="Phân trang" className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || page <= 1}
          onClick={() => setPage(page - 1)}
        >
          Trang trước
        </button>
        <span className="tabular-nums" aria-live="polite">
          Trang {page}
        </span>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || items.length < PAGE_SIZE}
          onClick={() => setPage(page + 1)}
        >
          Trang sau
        </button>
      </nav>
    </div>
  );
}

function SettlementSummary({ items }: { items: SettlementPolicy[] }) {
  const approved = items.filter((item) => item.status === 'APPROVED').length;
  const pending = items.filter((item) => item.status === 'PENDING_REVIEW').length;
  return (
    <section aria-label="Tóm tắt trang hiện tại" className="grid gap-3 sm:grid-cols-3">
      <StatCard
        label="Phiên bản trên trang"
        value={items.length}
        tone={items.length ? 'info' : 'neutral'}
        icon={CalendarRange}
      />
      <StatCard
        label="Đã duyệt"
        value={approved}
        tone={approved ? 'ok' : 'neutral'}
        icon={CircleCheck}
      />
      <StatCard
        label="Chờ duyệt"
        value={pending}
        tone={pending ? 'warn' : 'neutral'}
        icon={ListChecks}
      />
    </section>
  );
}
