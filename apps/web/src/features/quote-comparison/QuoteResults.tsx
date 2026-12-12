import { useEffect, useState } from 'react';
import { MapPin } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CarrierChip, carrierInfo } from '@/components/ui/carrier-chip';
import { useCarrierAccountOptions } from '@/features/carriers/accounts/CarrierAccountPicker';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { OptionRow } from './QuoteOptionRow';
import { StationPanel } from './StationPanel';
import type { WarehouseOption } from '@/features/orders/source-order/api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { quoteServiceLabel } from '@/features/live-quotes/quote-service-label';
import {
  filterRows,
  handoffRank,
  mapRows,
  type Filter,
  filters,
  expired,
  selectedHandoff,
} from './route-model';
import type { QuoteComparisonData, QuoteBadge } from './quote-types';

const badges = {
  CHEAPEST: ['Rẻ nhất', 'Tổng phí thấp nhất'],
  FASTEST: ['Nhanh nhất', 'Thời gian giao cam kết ngắn nhất'],
  BALANCED: ['Cân bằng', 'Cân đối giữa tổng phí và tốc độ giao'],
} as const;
const locators = {
  GHN: 'https://ghn.vn/pages/diem-giao-nhan',
  GHTK: 'https://ghtk.vn/tra-cuu-buu-cuc/',
  JT: 'https://jtexpress.vn/vi/tracking?type=office-point',
  VIETTEL_POST: 'https://en.viettelpost.com.vn/tim-kiem-buu-cuc',
};
const unknown = 'Chưa có dữ liệu';
export function QuoteResults({
  data,
  locked,
  retry,
  token,
  draftId,
  warehouse,
  onSessionInvalid,
}: {
  data: QuoteComparisonData;
  locked: boolean;
  retry: (id: string) => void;
  token: string;
  draftId: string;
  warehouse?: WarehouseOption;
  onSessionInvalid: SessionInvalid;
}) {
  const [filter, setFilter] = useState<Filter>('ALL');
  const [selection, select] = useState('');
  const [sort, setSort] = useState('fee');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const accounts = useCarrierAccountOptions(token);
  const rows = filterRows(mapRows(data), filter).sort(
    (a, b) =>
      handoffRank(a, filter) - handoffRank(b, filter) ||
      (sort === 'fee'
        ? a.total_fee_vnd - b.total_fee_vnd
        : (a.sla_days?.max_days ?? Infinity) - (b.sla_days?.max_days ?? Infinity))
  );
  const current = rows.find((r) => r.key === selection);
  const dropoff =
    current && !locked && !expired(current, now) && selectedHandoff(current, filter) === 'DROPOFF'
      ? current
      : null;
  const failures = data.results.filter(
    (r) => !data.options.some((o) => o.carrier_account_id === r.carrier_account_id)
  );
  const alias = (id: string) =>
    accounts.kind === 'ok'
      ? (accounts.options.find((a) => a.id === id)?.label ?? 'Tài khoản chưa có tên')
      : 'Tài khoản chưa có tên';
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Cách bàn giao" className="flex gap-2 overflow-x-auto pb-1">
        {(Object.keys(filters) as Filter[]).map((f) => (
          <Button
            key={f}
            type="button"
            variant={f === filter ? 'default' : 'outline'}
            className="min-h-11 rounded-full"
            aria-pressed={filter === f}
            onClick={() => {
              setFilter(f);
              select('');
            }}
          >
            {filters[f]}
          </Button>
        ))}
      </div>
      {!!data.options.length && (
        <section
          aria-label="Phương án đề xuất"
          tabIndex={0}
          className="flex snap-x gap-3 overflow-x-auto pb-1 md:grid md:grid-cols-3"
        >
          {(Object.keys(badges) as QuoteBadge[]).map((b) => {
            const winner = rows.find(
              (r) => r.badges.includes(b) && r.fetchedAt && !expired(r, now)
            );
            return (
              <button
                key={b}
                type="button"
                disabled={!winner || locked}
                className="modern-card min-w-48 snap-start space-y-1 p-4 text-left md:min-w-0"
                onClick={() => winner && select(winner.key)}
              >
                <span className="badge-info">{badges[b][0]}</span>
                <strong className="block">
                  {winner
                    ? carrierInfo(winner.carrier_code).name +
                      ' · ' +
                      quoteServiceLabel(winner.service_code)
                    : unknown}
                </strong>
                {winner && (
                  <>
                    <span className="block text-sm">{badges[b][1]}</span>
                    <b className="tabular-nums">{formatVnd(winner.total_fee_vnd)}</b>
                  </>
                )}
              </button>
            );
          })}
        </section>
      )}
      {data.options.length > 0 && data.options.every((o) => !o.badges.length) && (
        <p role="status">So sánh lại toàn bộ hãng để cập nhật đề xuất.</p>
      )}
      <div className="grid items-start gap-4 xl:grid-cols-3">
        <div className="min-w-0 space-y-4 xl:col-span-2">
          <section className="modern-card overflow-hidden">
            <header className="flex flex-wrap items-center justify-between gap-2 p-4">
              <h2 className="font-bold">{rows.length} phương án có giá</h2>
              <label className="text-sm">
                Sắp xếp{' '}
                <select
                  className="modern-input min-h-11"
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                >
                  <option value="fee">Tổng phí thấp nhất</option>
                  <option value="sla">Giao sớm nhất</option>
                </select>
              </label>
            </header>
            {!rows.length && (
              <p role="status" className="p-4">
                {data.options.length
                  ? 'Chưa có phương án khớp cách bàn giao.'
                  : !data.results.length
                    ? 'Chưa có tài khoản báo giá'
                    : failures.every(
                          (r) =>
                            r.availability === 'UNSUPPORTED' &&
                            !/NOT_MAPPED|NOT_CONFIRMED|NO_MATCHING_SERVICE/.test(
                              r.reason_code ?? ''
                            )
                        )
                      ? 'Mọi hãng từ chối tuyến'
                      : failures.every((r) => r.availability === 'UNKNOWN_ERROR')
                        ? 'Mọi hãng đều lỗi hoặc quá giờ'
                        : 'Chưa có báo giá khả dụng'}
              </p>
            )}
            {rows.map((row) => (
              <OptionRow
                key={row.key}
                row={row}
                selected={current === row}
                draftId={draftId}
                filter={filter}
                alias={alias(row.carrier_account_id)}
                locked={locked}
                now={now}
                choose={() => select(row.key)}
              />
            ))}
            {data.truncated && <p className="p-4">Danh sách tài khoản đã được giới hạn.</p>}
          </section>
          {!!failures.length && (
            <section className="modern-card space-y-3 p-4">
              <h2 className="font-bold">Hãng chưa có giá</h2>
              {failures.map((r) => (
                <div
                  key={r.carrier_account_id}
                  className="flex flex-wrap items-center gap-3 border-t border-(--border-subtle) pt-2"
                >
                  <CarrierChip code={r.carrier_code} />
                  <span>
                    {r.reason_code === 'ADAPTER_UNAVAILABLE'
                      ? 'Sắp tích hợp'
                      : r.availability === 'ACCOUNT_ACTION_REQUIRED'
                        ? 'Cần xử lý tài khoản'
                        : r.availability === 'UNSUPPORTED'
                          ? 'Không hỗ trợ'
                          : r.reason_code === 'TIMEOUT'
                            ? 'Quá thời gian phản hồi'
                            : 'Chưa có giá'}
                  </span>
                  <span>{r.refusal_message ?? r.reason_code ?? unknown}</span>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={locked}
                    onClick={() => retry(r.carrier_account_id)}
                  >
                    Thử lại {carrierInfo(r.carrier_code).name}
                  </Button>
                </div>
              ))}
            </section>
          )}
        </div>
        <aside
          id="station-panel"
          aria-labelledby="station-heading"
          className="modern-card min-w-0 space-y-2 p-4 xl:sticky xl:top-4"
        >
          <h2 id="station-heading" className="flex items-center gap-2 font-bold">
            <MapPin size={18} aria-hidden="true" />
            {dropoff ? `Điểm gửi ${carrierInfo(dropoff.carrier_code).name} gần kho` : 'Điểm gửi'}
          </h2>
          {dropoff?.carrier_code === 'GHN' && warehouse ? (
            <StationPanel
              key={dropoff.key + warehouse.id}
              token={token}
              account={dropoff.carrier_account_id}
              warehouse={warehouse}
              onSessionInvalid={onSessionInvalid}
            />
          ) : dropoff ? (
            <>
              <p>Chưa có dữ liệu</p>
              <a
                className="btn-secondary inline-flex min-h-11 items-center"
                href={locators[dropoff.carrier_code]}
                target="_blank"
                rel="noreferrer"
              >
                Tra bưu cục {carrierInfo(dropoff.carrier_code).name} ↗
              </a>
            </>
          ) : (
            <p className="text-sm">Chọn phương án tự mang ra bưu cục để xem điểm gửi.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
