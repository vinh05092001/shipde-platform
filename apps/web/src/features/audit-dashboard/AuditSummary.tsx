'use client';

import React, { useState } from 'react';
import type { AuditDashboard } from '@shipde/contracts';
import { ErrorPanel, ForbiddenPanel, LoadingPanel } from '@/components/notifications/StatePanels';
import { formatVnd } from '@/features/audit-findings/labels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import { loadSummary, MONEY_LABELS, MONEY_LEVELS } from './summary-api';

const FINDING_LABEL = {
  D1_WEIGHT: 'Lệch khối lượng',
  D2_FREIGHT: 'Lệch cước phí',
  D3_SURCHARGE: 'Lệch phụ phí',
  D4_DUPLICATE: 'Dòng bảng kê trùng',
  D5_COD_MISMATCH: 'Lệch tiền thu hộ',
  D6_OVERDUE_COD: 'Quá hạn chuyển tiền thu hộ',
  D7_MISSING: 'Thiếu dòng bảng kê',
} satisfies Record<AuditDashboard['findings'][number]['type'], string>;

const number = new Intl.NumberFormat('vi-VN');
const formatCount = (count: number) => number.format(count);

function Quality({ data }: { data: AuditDashboard['data_quality'] }) {
  const rows = data?.statement_rows;
  const lines = data?.import_lines;
  return (
    <section aria-labelledby="quality-heading" className="modern-card space-y-3 p-4 sm:p-5">
      <h2 id="quality-heading" className="font-semibold">
        Chất lượng dữ liệu
      </h2>
      {rows && lines ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <CountList
            title="Dòng bảng kê"
            pairs={[
              ['Khớp chính xác', rows.matched_exact],
              ['Khớp gần đúng', rows.matched_fuzzy],
              ['Chưa khớp', rows.unmatched],
              ['Có nhiều kết quả khớp', rows.ambiguous],
            ]}
          />
          <CountList
            title="Dòng nhập từ tất cả phiên bản"
            pairs={[
              ['Hợp lệ', lines.valid],
              ['Cảnh báo', lines.warning],
              ['Lỗi', lines.error],
            ]}
          />
        </div>
      ) : (
        <p className="text-sm text-(--text-secondary)">
          Chỉ hiển thị dữ liệu bảng kê khi bạn có quyền trên toàn cửa hàng.
        </p>
      )}
    </section>
  );
}

function CountList({ title, pairs }: { title: string; pairs: [string, number][] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <dl className="space-y-2 text-sm">
        {pairs.map(([label, count]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-(--text-secondary)">{label}</dt>
            <dd className="shrink-0 font-semibold tabular-nums">{formatCount(count)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Figures({ data }: { data: AuditDashboard }) {
  return (
    <>
      <section aria-labelledby="evidence-heading" className="space-y-3">
        <h2 id="evidence-heading" className="font-semibold">
          Tiền theo mức chứng cứ
        </h2>
        <p className="text-sm text-(--text-secondary)">
          Theo dõi từng mức riêng vì một khoản có thể xuất hiện ở nhiều mức.
        </p>
        <dl className="grid gap-3 min-[360px]:grid-cols-2 xl:grid-cols-4">
          {MONEY_LEVELS.map((level) => {
            const { count, amount_vnd } = data.money_levels[level];
            return (
              <div key={level} className="modern-card min-w-0 space-y-1 p-4">
                <dt className="text-sm text-(--text-secondary)">{MONEY_LABELS[level]}</dt>
                <dd className="break-words text-xl font-bold tabular-nums sm:text-2xl">
                  {formatVnd(amount_vnd)}
                </dd>
                <dd className="text-sm tabular-nums text-(--text-secondary)">
                  {formatCount(count)}{' '}
                  {level === 'suspected' || level === 'verified' ? 'sai lệch' : 'yêu cầu bồi hoàn'}
                </dd>
              </div>
            );
          })}
        </dl>
      </section>
      <Quality data={data.data_quality} />
      <div className="grid gap-4 xl:grid-cols-2">
        <section aria-labelledby="shipments-heading" className="modern-card min-w-0 p-4 sm:p-5">
          <h2 id="shipments-heading" className="mb-3 font-semibold">
            Trạng thái vận đơn
          </h2>
          <table aria-labelledby="shipments-heading" className="w-full text-sm">
            <thead className="text-(--text-secondary)">
              <tr>
                <th scope="col" className="pb-2 text-left">
                  Trạng thái
                </th>
                <th scope="col" className="pb-2 text-right">
                  Số vận đơn
                </th>
              </tr>
            </thead>
            <tbody>
              {data.shipment_statuses.map(({ status, count }) => (
                <tr key={status} className="border-t border-(--border-subtle)">
                  <th scope="row" className="py-2 pr-2 text-left font-normal">
                    {SHIPMENT_STATUS_LABEL[status]}
                  </th>
                  <td className="py-2 text-right tabular-nums">{formatCount(count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section aria-labelledby="findings-heading" className="modern-card min-w-0 p-4 sm:p-5">
          <h2 id="findings-heading" className="mb-3 font-semibold">
            Sai lệch theo loại
          </h2>
          <table aria-labelledby="findings-heading" className="w-full text-sm">
            <thead className="text-(--text-secondary)">
              <tr>
                <th scope="col" className="pb-2 text-left">
                  Loại sai lệch
                </th>
                <th scope="col" className="pb-2 pl-2 text-right">
                  Đang mở
                </th>
                <th scope="col" className="pb-2 pl-2 text-right">
                  Đã đóng
                </th>
              </tr>
            </thead>
            <tbody>
              {data.findings.map(({ type, open_count, closed_count }) => (
                <tr key={type} className="border-t border-(--border-subtle)">
                  <th scope="row" className="py-2 text-left font-normal">
                    {FINDING_LABEL[type]}
                  </th>
                  <td className="py-2 pl-2 text-right tabular-nums">{formatCount(open_count)}</td>
                  <td className="py-2 pl-2 text-right tabular-nums">{formatCount(closed_count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}

export function AuditSummary({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [attempt, setAttempt] = useState(0);
  const { loading, data, failure } = useSessionRequest(
    token,
    attempt,
    loadSummary,
    onSessionInvalid
  );
  if (loading) return <LoadingPanel label="Đang tải số liệu kiểm tra đối soát…" />;
  if (data) return <Figures data={data} />;
  if (!failure) return null;
  if (failure.error.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn chưa được cấp quyền xem bảng kiểm tra đối soát."
        correlationId={failure.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );
  }
  return (
    <ErrorPanel
      title="Chưa tải được số liệu kiểm tra đối soát"
      error={{ message: 'Hãy thử tải lại số liệu.', correlationId: failure.correlationId }}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
