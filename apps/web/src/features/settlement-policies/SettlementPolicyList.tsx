'use client';

import React, { useState } from 'react';
import type { SettlementPolicy } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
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
    if (id && !known.has(id)) known.set(id, id);
  return known;
}

/** Why accounts show as ids; the list and the form still work (D18). */
export function namesFailureText({ forbidden, correlationId }: NamesFailure) {
  const ref = correlationId ? ` (mã tham chiếu ${correlationId})` : '';
  return forbidden
    ? `Bạn không có quyền xem danh sách tài khoản hãng${ref}, nên tài khoản hiển thị bằng mã.`
    : `Không tải được danh sách tài khoản hãng${ref}, nên tài khoản hiển thị bằng mã. Tải lại trang để thử lại.`;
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
      <ForbiddenPanel
        message={error.message}
        correlationId={error.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );

  let body: React.ReactNode;
  if (loading) body = <LoadingPanel label="Đang tải chính sách đối soát" />;
  else if (error?.kind === 'replaced')
    body = (
      <section
        role="alert"
        data-testid="state-session-replaced"
        className="modern-card space-y-3 p-6"
      >
        <h2 className="font-semibold">Phiên này đã được thay bằng một lần đăng nhập khác</h2>
        <p className="text-sm text-(--text-secondary)">Tải lại trang để tiếp tục.</p>
        <CorrelationId value={error.correlationId} />
      </section>
    );
  else if (error)
    body = <ErrorPanel title="Không tải được chính sách đối soát" error={error} onRetry={retry} />;
  else if (items.length === 0)
    body = (
      <section data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
        <h2 className="font-semibold">
          {page > 1
            ? 'Trang này không còn phiên bản nào'
            : 'Chưa có phiên bản chính sách đối soát nào'}
        </h2>
        <p className="text-sm text-(--text-secondary)">
          Mỗi phiên bản ghi ngày đủ điều kiện, lịch chốt phiên, ngày nghỉ, thời gian chuyển tiền và
          nguồn hợp đồng của một tài khoản hãng.
        </p>
        {page > 1 && (
          <button type="button" className="btn-secondary" onClick={() => setPage(page - 1)}>
            Về trang trước
          </button>
        )}
      </section>
    );
  else
    body = byAccount(items).map(({ account: group, versions }) => (
      <div
        key={group}
        data-testid={`account-${group}`}
        role="region"
        aria-labelledby={`settlement-account-${group}`}
        tabIndex={0}
        className="relative overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)"
      >
        <table className="modern-table">
          <caption
            id={`settlement-account-${group}`}
            className="p-3 text-left text-sm font-semibold"
          >
            Tài khoản hãng{' '}
            {accounts.get(group.toLowerCase()) !== group.toLowerCase() ? (
              <span data-testid="account-name">{accounts.get(group.toLowerCase())}</span>
            ) : (
              <code className="font-mono break-all">{group}</code>
            )}
          </caption>
          <thead>
            <tr>
              <th scope="col">Phiên bản</th>
              <th scope="col">Trạng thái</th>
              <th scope="col">Đủ điều kiện</th>
              <th scope="col">Chốt phiên</th>
              <th scope="col">Chuyển tiền</th>
              <th scope="col">Hiệu lực</th>
              <th scope="col">Thao tác</th>
            </tr>
          </thead>
          <tbody>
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
    ));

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
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="settlement-account-filter">Tài khoản hãng</label>
        <select
          id="settlement-account-filter"
          className="modern-input w-full max-w-md rounded-lg px-3 py-2 sm:w-auto"
          value={account ?? ''}
          onChange={(event) => setAccount(event.target.value || null)}
        >
          <option value="">Tất cả tài khoản</option>
          {[...accounts].map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {namesFailure && (
        <p
          role="alert"
          data-testid="account-names-failed"
          className="text-sm text-(--text-secondary)"
        >
          {namesFailureText(namesFailure)}
        </p>
      )}
      {outcome && (
        <section
          role={outcome.kind === 'done' ? 'status' : 'alert'}
          data-testid={`review-${outcome.kind}`}
          className="modern-card space-y-1 p-4 text-sm"
        >
          <p>{outcome.message}</p>
          <CorrelationId value={outcome.correlationId} />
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
