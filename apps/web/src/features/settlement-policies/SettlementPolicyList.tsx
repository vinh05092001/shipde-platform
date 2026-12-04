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
import { PAGE_SIZE } from './settlement-policies-api';
import { SettlementPolicyRow } from './SettlementPolicyRow';
import { useSettlementPolicies } from './useSettlementPolicies';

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
  const { page, setPage, retry, loading, data, error, access, busy, outcome, review } =
    useSettlementPolicies(owner, onSessionInvalid);
  const items = data?.items ?? [];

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
    body = byAccount(items).map(({ account, versions }) => (
      <div
        key={account}
        data-testid={`account-${account}`}
        className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)"
      >
        <table className="modern-table">
          <caption className="p-3 text-left text-sm font-semibold">
            Tài khoản hãng <code className="font-mono break-all">{account}</code>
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
