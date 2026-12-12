import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/Skeleton';
import type { WarehouseOption } from '@/features/orders/source-order/api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { fetchStationPanel, fetchStationUiConfig } from './station-api';
import { pin, rankStations, type Point, type StationState } from './stations';

const maps = 'https://www.google.com/maps/';
const locator = 'https://ghn.vn/pages/diem-giao-nhan';
const link = 'inline-flex min-h-11 items-center font-semibold text-(--primary) underline';
const time = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
});
const km = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function StationList({
  data,
  origin,
  loadMapsEmbedKey,
}: {
  data: Extract<StationState, { kind: 'list' }>['data'];
  origin: Point | null;
  loadMapsEmbedKey?: (signal: AbortSignal) => Promise<string | null>;
}) {
  const [selected, setSelected] = useState<{ index: number; key: string } | null>(null);
  // Set once a fresh config answered without a usable key: hide the button and say why.
  const [mapOff, setMapOff] = useState<number | null>(null);
  const mapRequest = useRef<AbortController | null>(null);
  useEffect(() => () => mapRequest.current?.abort(), []);

  async function toggleMap(index: number) {
    mapRequest.current?.abort();
    setSelected(null);
    if (selected?.index === index || !loadMapsEmbedKey) return;

    const controller = new AbortController();
    mapRequest.current = controller;
    const key = await loadMapsEmbedKey(controller.signal);
    if (controller.signal.aborted) return;
    if (key) setSelected({ index, key });
    else setMapOff(index);
  }

  const source = (
    <small className="text-xs text-(--text-secondary)" title={data.source}>
      Nguồn: {data.source.split(' ')[0]} · cập nhật{' '}
      <time dateTime={data.fetched_at}>{time.format(new Date(data.fetched_at))}</time>
    </small>
  );
  if (!data.stations.length)
    return (
      <div role="status">
        <p>GHN không có điểm gửi trong khu vực này</p>
        {source}
      </div>
    );
  return (
    <ol className="divide-y divide-(--border-subtle)">
      {rankStations(data.stations, origin).map((station, index) => {
        const { name, address, point, km: distance } = station;
        const coords = point && `${point.lat},${point.lng}`;
        const expanded = selected?.index === index;
        const embed =
          coords &&
          expanded &&
          `${maps}embed/v1/place?key=${encodeURIComponent(selected.key)}&q=${coords}&region=VN&language=vi&zoom=16`;
        return (
          <li key={`${station.id}-${index}`} className="flex gap-3 py-3">
            <span
              aria-hidden="true"
              className="grid size-7 shrink-0 place-items-center rounded-full bg-(--bg-app) text-sm font-bold"
            >
              {index + 1}
            </span>
            <div className="min-w-0 flex-1 space-y-1 break-words">
              <h3 className="font-semibold">{name ?? 'Chưa có dữ liệu'}</h3>
              <p>{address ?? 'Chưa có dữ liệu'}</p>
              {distance !== null && (
                <p className="tabular-nums">{km.format(distance)} km · đường chim bay</p>
              )}
              {source}
              {coords && (
                <div className="flex flex-wrap items-center gap-x-4">
                  <a
                    className={link}
                    href={maps + 'dir/?api=1&destination=' + encodeURIComponent(coords)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Chỉ đường
                  </a>
                  {loadMapsEmbedKey && mapOff === null && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      aria-expanded={expanded}
                      onClick={() => void toggleMap(index)}
                    >
                      {expanded ? 'Ẩn bản đồ' : 'Xem bản đồ'}
                    </Button>
                  )}
                </div>
              )}
              {mapOff === index && (
                <p role="status" className="text-sm text-(--text-secondary)">
                  Bản đồ chưa bật hoặc chưa sẵn sàng. Dùng “Chỉ đường” để mở Google Maps.
                </p>
              )}
              {embed && (
                <iframe
                  title={'Bản đồ điểm gửi ' + (name ?? index + 1)}
                  loading="lazy"
                  referrerPolicy="strict-origin"
                  className="h-52 w-full rounded-lg border-0"
                  src={embed}
                />
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function StationPanel({
  token,
  account,
  warehouse,
  onSessionInvalid,
}: {
  token: string;
  account: string;
  warehouse: WarehouseOption;
  onSessionInvalid: SessionInvalid;
}) {
  const [result, setResult] = useState<{ state: StationState; mapsAvailable?: boolean }>({
    state: { kind: 'loading' },
  });
  const { state, mapsAvailable } = result;
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void fetchStationPanel(token, account, warehouse.canonical_address, controller.signal)
      .catch(() => ({ state: { kind: 'outage' } }) as const)
      .then((next) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        if (next.state.kind === 'unauthorized') onSessionInvalid(session, next.state.correlationId);
        else setResult(next);
      });
    return () => controller.abort();
  }, [token, account, warehouse, onSessionInvalid, attempt]);

  async function loadMapsEmbedKey(signal: AbortSignal) {
    const session = beginLedgerSession(token);
    const next = await fetchStationUiConfig(token, signal);
    if (signal.aborted || !isCurrentSession(session)) return null;
    if (next.kind === 'unauthorized') onSessionInvalid(session, next.correlationId);
    // The API only projects a key while maps_embed is enabled.
    return next.kind === 'config' ? next.config.maps_embed_key : null;
  }

  return (
    <div className="border-t border-(--border-subtle) pt-2 text-sm">
      {state.kind === 'loading' && (
        <div role="status" className="space-y-2 py-2">
          <span className="sr-only">Đang tải điểm gửi</span>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      )}
      {state.kind === 'list' && (
        <StationList
          data={state.data}
          origin={pin(warehouse.latitude, warehouse.longitude)}
          loadMapsEmbedKey={mapsAvailable ? loadMapsEmbedKey : undefined}
        />
      )}
      {(state.kind === 'permission' || state.kind === 'unmapped' || state.kind === 'disabled') && (
        <div role="status">
          <p>
            {state.kind === 'permission'
              ? 'Tài khoản chưa có quyền tra cứu bưu cục'
              : state.kind === 'disabled'
                ? 'Tra cứu bưu cục đang tắt'
                : 'Chưa xác minh mã quận/huyện và phường/xã của kho trên GHN.'}
          </p>
          {state.kind === 'permission' && state.message && <p>{state.message}</p>}
          <a className={link} href={locator} target="_blank" rel="noopener noreferrer">
            Tra cứu trên trang GHN
          </a>
        </div>
      )}
      {state.kind === 'forbidden' && (
        <p role="alert">Bạn không có quyền tra cứu điểm gửi của tài khoản này.</p>
      )}
      {state.kind === 'refused' && <p role="alert">{state.message}</p>}
      {state.kind === 'outage' && (
        <div role="alert">
          <p>Chưa thể tải điểm gửi GHN.</p>
          <Button
            type="button"
            variant="outline"
            className="my-2 min-h-11"
            onClick={() => {
              setResult({ state: { kind: 'loading' } });
              retry((n) => n + 1);
            }}
          >
            Thử lại tra cứu
          </Button>
        </div>
      )}
    </div>
  );
}
