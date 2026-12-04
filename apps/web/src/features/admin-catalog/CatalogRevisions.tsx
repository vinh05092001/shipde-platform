'use client';

import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { CarrierCatalogRevisionSummary } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { REVISION_LIMIT, type CatalogRevisionList } from './catalog-api';
import { useCatalogRevisions } from './useCatalogRevisions';

type CountKey = keyof CarrierCatalogRevisionSummary['counts'];

/** Column order and labels for the six A1 counts. */
const COLUMNS: { key: CountKey; label: string }[] = [
  { key: 'carriers', label: 'Hãng' },
  { key: 'services', label: 'Dịch vụ' },
  { key: 'statuses', label: 'Trạng thái' },
  { key: 'fee_components', label: 'Thành phần phí' },
  { key: 'mappings', label: 'Ánh xạ' },
  { key: 'unmapped_mappings', label: 'Chưa ánh xạ' },
];

const count = (n: number) => n.toLocaleString('vi-VN');

function RevisionRow({ revision }: { revision: CarrierCatalogRevisionSummary }) {
  const unmapped = revision.counts.unmapped_mappings;
  return (
    <tr data-testid={`revision-row-${revision.catalog_revision}`}>
      <th scope="row" className="font-mono text-sm break-all">
        {revision.catalog_revision}
        {revision.live && <span className="badge-ok ml-2">Đang phục vụ cửa hàng</span>}
      </th>
      {COLUMNS.map(({ key }) => (
        <td key={key} className="tabular-nums" data-testid={`${key}-${revision.catalog_revision}`}>
          {key === 'unmapped_mappings' && unmapped > 0 ? (
            <span className="badge-warn">{count(unmapped)}</span>
          ) : (
            count(revision.counts[key])
          )}
        </td>
      ))}
    </tr>
  );
}

/** D15: the live revision named above the table, even when it has no rows yet. */
function LiveSummary({ list }: { list: CatalogRevisionList }) {
  const listed = list.items.some((item) => item.live);
  return (
    <p className="text-sm" data-testid="live-revision">
      Cửa hàng đang đọc phiên bản <code className="font-mono">{list.liveRevision}</code>
      {listed ? '.' : '. Phiên bản này chưa có dòng nào trong danh mục.'}
    </p>
  );
}

function RevisionTable({ list }: { list: CatalogRevisionList }) {
  return (
    <div className="space-y-3">
      <LiveSummary list={list} />
      {list.truncated && (
        <p role="status" data-testid="state-truncated" className="badge-info">
          Chỉ hiển thị {REVISION_LIMIT} phiên bản mới nhất; các phiên bản cũ hơn không được liệt kê.
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
        <table className="modern-table" data-testid="revision-table">
          <caption className="sr-only">Phiên bản danh mục hãng vận chuyển, mới nhất trước</caption>
          <thead>
            <tr>
              <th scope="col">Phiên bản</th>
              {COLUMNS.map(({ key, label }) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.items.map((revision) => (
              <RevisionRow key={revision.catalog_revision} revision={revision} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** FEAT-ADM-01 Slice B: Quản trị Ship Dễ → danh mục hãng vận chuyển (read only). */
export function CatalogRevisions({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: () => void;
}) {
  const q = useCatalogRevisions(token, onSessionInvalid);

  if (q.denied?.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={q.denied.message}
        correlationId={q.denied.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        onRetry={q.recheck}
      />
    );
  }
  // The page swaps to its sign-in panel once the session is dropped.
  if (q.denied) return null;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          className="btn-secondary inline-flex items-center gap-2"
          disabled={q.loading}
          onClick={q.reload}
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          {q.loading ? 'Đang tải…' : 'Tải lại'}
        </button>
      </div>
      {q.loading ? (
        <LoadingPanel label="Đang tải phiên bản danh mục" />
      ) : q.error ? (
        <ErrorPanel title="Không tải được danh mục" error={q.error} onRetry={q.reload} />
      ) : !q.data ? null : q.data.items.length === 0 ? (
        <section data-testid="state-empty" className="modern-card space-y-3 p-6 text-center">
          <h2 className="font-semibold">Danh mục chưa có phiên bản nào</h2>
          <LiveSummary list={q.data} />
        </section>
      ) : (
        <RevisionTable list={q.data} />
      )}
      {q.data && <CorrelationId value={q.data.correlationId} />}
    </div>
  );
}
