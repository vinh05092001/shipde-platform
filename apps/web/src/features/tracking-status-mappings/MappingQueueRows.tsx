'use client';

import { ListPlus } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL } from '@/features/tracking/labels';
import type {
  CarrierCode,
  TrackingCanonicalStatus,
  TrackingStatusResolution,
  TrackingUnmappedStatus,
} from './tracking-status-mappings-api';

export const CANONICAL_LABELS: Record<TrackingCanonicalStatus, string> = {
  READY_TO_PICK: 'Chờ lấy hàng',
  PICKING: 'Đang lấy hàng',
  PICKED: 'Đã lấy hàng',
  IN_TRANSIT: 'Đang trung chuyển',
  OUT_FOR_DELIVERY: 'Đang giao hàng',
  DELIVERED: 'Đã giao',
  DELIVERY_FAILED: 'Giao thất bại',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELLED: 'Đã hủy',
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
};

const STATUS_TONE: Partial<Record<TrackingCanonicalStatus, StatusTone>> = {
  READY_TO_PICK: 'neutral',
  PICKING: 'info',
  PICKED: 'info',
  IN_TRANSIT: 'info',
  OUT_FOR_DELIVERY: 'brand',
  DELIVERED: 'ok',
  DELIVERY_FAILED: 'risk',
  RETURNING: 'warn',
  RETURNED: 'ok',
  LOST: 'risk',
  DAMAGED: 'risk',
};

const REASON_LABELS = {
  NO_EFFECTIVE_VERSION: 'Chưa có phiên bản hiệu lực',
  RAW_STATUS_NOT_MAPPED: 'Chưa có quy tắc cho mã này',
} as const;

export const mappingReason = (reason: TrackingUnmappedStatus['last_reason']) =>
  REASON_LABELS[reason];

export function MappingResolution({ value }: { value: TrackingStatusResolution }) {
  const status = value.canonical_status;
  const mapped = value.disposition === 'MAPPED' && status !== null;
  const label = mapped ? CANONICAL_LABELS[status] : 'Chưa ánh xạ';
  const detail = mapped ? value.mapping_version : value.reason && mappingReason(value.reason);
  return (
    <div className="min-w-0 space-y-1">
      <StatusBadge
        label={label}
        title={label}
        tone={mapped ? (STATUS_TONE[status] ?? 'neutral') : 'warn'}
      />
      {detail && (
        <p className="truncate text-meta text-(--text-secondary)" title={detail}>
          {detail}
        </p>
      )}
    </div>
  );
}

function watchDesktop(listener: () => void) {
  const media = window.matchMedia('(min-width: 768px)');
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
const isDesktop = () => window.matchMedia('(min-width: 768px)').matches;
const initialDesktop = () => false;

export function MappingQueueRows({
  rows,
  onStage,
}: {
  rows: TrackingUnmappedStatus[];
  onStage: (carrier: CarrierCode, rawStatus: string) => void;
}) {
  const desktop = useSyncExternalStore(watchDesktop, isDesktop, initialDesktop);
  const action = (row: TrackingUnmappedStatus) => (
    <button
      type="button"
      title="Đưa vào bản phát hành"
      aria-label="Đưa vào bản phát hành"
      className="btn-secondary size-10 justify-center p-0"
      onClick={() => onStage(row.carrier_code, row.raw_status)}
    >
      <ListPlus size={17} aria-hidden="true" />
    </button>
  );
  const raw = (row: TrackingUnmappedStatus) => (
    <code className="block truncate text-meta text-(--text-muted)" title={row.raw_status}>
      {row.raw_status}
    </code>
  );

  return desktop ? (
    <div className="overflow-x-auto">
      <table
        aria-label="Trạng thái hãng cần đối chiếu"
        className="w-full min-w-180 table-fixed border-collapse text-left text-sm"
      >
        <thead>
          <tr className="border-b border-(--border-subtle) text-meta text-(--text-secondary)">
            <th scope="col" className="p-3">
              Hãng
            </th>
            <th scope="col" className="p-3">
              Mã gốc của hãng
            </th>
            <th scope="col" className="p-3 text-right">
              Số lần gặp
            </th>
            <th scope="col" className="p-3">
              Lý do gần nhất
            </th>
            <th scope="col" className="p-3">
              Kết quả hiện tại
            </th>
            <th scope="col" className="w-20 p-3">
              <span className="sr-only">Thao tác</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-(--border-subtle)">
          {rows.map((row) => {
            const reason = mappingReason(row.last_reason);
            return (
              <tr key={`${row.carrier_code}:${row.raw_status}`}>
                <th
                  scope="row"
                  className="truncate p-3 font-medium"
                  title={CARRIER_LABEL[row.carrier_code]}
                >
                  {CARRIER_LABEL[row.carrier_code]}
                </th>
                <td className="p-3">{raw(row)}</td>
                <td className="truncate p-3 text-right tabular-nums" title={String(row.seen_count)}>
                  {row.seen_count}
                </td>
                <td className="truncate p-3" title={reason}>
                  {reason}
                </td>
                <td className="p-3">
                  <MappingResolution value={row.current} />
                </td>
                <td className="p-3 text-right">{action(row)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  ) : (
    <ul aria-label="Trạng thái hãng cần đối chiếu" className="divide-y divide-(--border-subtle)">
      {rows.map((row) => (
        <li className="space-y-2 py-3" key={`${row.carrier_code}:${row.raw_status}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium">{CARRIER_LABEL[row.carrier_code]}</p>
              {raw(row)}
            </div>
            {action(row)}
          </div>
          <MappingResolution value={row.current} />
          <p className="text-meta text-(--text-secondary)">{mappingReason(row.last_reason)}</p>
          <p className="text-meta tabular-nums">Số lần gặp: {row.seen_count}</p>
        </li>
      ))}
    </ul>
  );
}
