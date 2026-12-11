'use client';

import React, { useState } from 'react';
import { CARRIER_LAUNCH_STATUS, isComingSoon } from '../carrier-launch';
import { ArrowUpRight, ChevronDown, Clock3, ShieldQuestion, Truck } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';

const partners = [
  {
    code: 'GHTK',
    name: 'GHTK',
    mark: 'GHTK',
    status: 'Kết nối bằng token',
    hint: 'Chọn GHTK trong cửa sổ kết nối để kiểm tra token.',
  },
  {
    code: 'VIETTEL_POST',
    name: 'Viettel Post',
    mark: 'VTP',
    status: 'Chờ hãng xác nhận',
    hint: 'Cần hãng xác nhận quyền kết nối.',
  },
  {
    code: 'JT',
    name: 'J&T Express',
    mark: 'J&T',
    status: 'Chờ hãng xác nhận',
    hint: 'Cần hãng xác nhận quyền kết nối.',
  },
];

export function CarrierSetup({
  codes,
  onOpen,
}: {
  codes: readonly string[];
  onOpen: (code: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <SectionCard
      title="Thiết lập và khả năng của hãng"
      icon={Truck}
      flush
      description="Tra cứu khả năng hỗ trợ trước khi thiết lập kết nối."
    >
      <ul className="grid divide-y divide-(--border-subtle) md:grid-cols-3 md:divide-x md:divide-y-0">
        {partners.map(({ code, mark, name, status, hint }) => (
          <li key={code} className="flex min-w-0 items-center gap-3 px-4 py-3">
            <span
              aria-hidden="true"
              className="grid size-11 shrink-0 place-items-center rounded-lg bg-(--bg-subtle) font-mono text-xs font-semibold text-(--text-secondary)"
            >
              {mark}
            </span>
            <div className="min-w-0 flex-1">
              <p className="mb-1 truncate font-semibold">{name}</p>
              <StatusBadge
                tone={code === 'GHTK' ? 'neutral' : 'warn'}
                icon={code === 'GHTK' ? Clock3 : ShieldQuestion}
                label={status}
                title={hint}
              />
              {isComingSoon(code) && (
                <p className="mt-1 text-xs font-medium text-(--text-secondary)">
                  Tích hợp ShipDe: {CARRIER_LAUNCH_STATUS}
                </p>
              )}
            </div>
            {codes.includes(code) && (
              <button
                type="button"
                className="btn-secondary shrink-0"
                title={`Xem khả năng của ${name}`}
                aria-label={`Xem khả năng của ${name}`}
                onClick={() => onOpen(code)}
              >
                <ArrowUpRight size={16} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="border-t border-(--border-subtle) px-4 py-2">
        <button
          type="button"
          className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-(--text-secondary)"
          aria-expanded={expanded}
          aria-controls="carrier-manual-guide"
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={16} aria-hidden="true" className={expanded ? 'rotate-180' : ''} />
          Hướng dẫn thiết lập
        </button>
        <div
          id="carrier-manual-guide"
          hidden={!expanded}
          className="space-y-1 pb-2 text-sm text-(--text-muted)"
        >
          <p>Chọn GHTK trong cửa sổ kết nối để tự kiểm tra token.</p>
          <p>Viettel Post và J&amp;T Express cần hãng xác nhận quyền kết nối.</p>
          <p>
            Các hãng này sẽ mở kết nối sau khi ShipDe chạy thử đầy đủ trên môi trường thử nghiệm của
            hãng.
          </p>
          <p>Có thể nhập mã vận đơn thủ công và dùng tệp sao kê để đối soát.</p>
        </div>
      </div>
    </SectionCard>
  );
}
