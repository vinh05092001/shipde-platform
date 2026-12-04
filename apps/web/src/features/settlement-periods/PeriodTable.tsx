'use client';

import type { SettlementPeriod } from '@shipde/contracts';
import React from 'react';
import { CorrelationId, ForbiddenPanel, SignInPanel } from '@/components/notifications/StatePanels';
import { formatDate, formatTime, STATUS_LABEL } from './labels';
import type { PeriodError } from './period-api';

/** D13: every OPEN row offers Close and every CLOSED row offers Reopen; A1 decides on the server. */
export function PeriodTable({
  periods,
  onAction,
}: {
  periods: SettlementPeriod[];
  onAction: (period: SettlementPeriod) => void;
}) {
  if (periods.length === 0)
    return (
      <p data-testid="periods-empty" className="modern-card p-5 text-sm text-(--text-secondary)">
        Chưa có kỳ đối soát nào để đóng hoặc mở lại.
      </p>
    );
  return (
    <table className="modern-card w-full text-left text-sm">
      <thead>
        <tr>
          <th className="p-3">Kỳ</th>
          <th className="p-3">Tài khoản hãng</th>
          <th className="p-3">Trạng thái</th>
          <th className="p-3">Đóng lúc</th>
          <th className="p-3">
            <span className="sr-only">Thao tác</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {periods.map((p) => (
          <tr key={p.id} data-testid={`period-${p.id}`} className="border-t">
            <td className="p-3">
              {formatDate(p.period_start)} – {formatDate(p.period_end)}
            </td>
            <td className="p-3 font-mono text-xs">{p.carrier_account_id.slice(0, 8)}</td>
            <td className="p-3" data-testid={`status-${p.id}`}>
              {STATUS_LABEL[p.status]}
            </td>
            <td className="p-3">{p.closed_at ? formatTime(p.closed_at) : '—'}</td>
            <td className="p-3 text-right">
              <button type="button" className="btn-secondary" onClick={() => onAction(p)}>
                {p.status === 'OPEN' ? 'Đóng kỳ' : 'Mở lại kỳ'}
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** D16: one state per list failure, fixed text and the lookup code; a 401 has no lookup code. */
export function ListFailure({ failure, onRetry }: { failure: PeriodError; onRetry: () => void }) {
  if (failure.kind === 'session') return <SignInPanel />;
  if (failure.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message="Xem và đóng kỳ đối soát cần quyền chạy và rà soát đối soát."
        correlationId={failure.correlationId}
        links={[{ href: '/', label: 'Về trang chủ' }]}
        onRetry={onRetry}
      />
    );
  return (
    <section role="alert" data-testid="periods-error" className="modern-card space-y-3 p-5">
      <h2 className="font-semibold">Không tải được danh sách kỳ</h2>
      <p className="text-sm text-(--text-secondary)">
        Kiểm tra kết nối rồi thử lại. Dữ liệu chưa được thay đổi.
      </p>
      <CorrelationId value={failure.correlationId} />
      <button type="button" className="btn-secondary" onClick={onRetry}>
        Thử lại
      </button>
    </section>
  );
}
