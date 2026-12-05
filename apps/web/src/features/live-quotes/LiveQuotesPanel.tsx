'use client';

import { useCallback, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CARRIER_LABEL, formatTimestamp } from '@/features/cod-ledger/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  buildLiveQuotePayload,
  type LiveQuoteDataView,
  LiveQuoteError,
  type LiveQuotePayload,
  type LiveQuoteResultView,
  requestLiveQuotes,
} from './live-quotes-api';

const AVAILABILITY_META: Record<
  LiveQuoteResultView['availability'],
  { label: string; className: string }
> = {
  AVAILABLE: {
    label: 'Có giá đặt đơn',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  },
  UNSUPPORTED: {
    label: 'Hãng không hỗ trợ tuyến/dịch vụ',
    className: 'border-slate-300 bg-slate-100 text-slate-700',
  },
  UNKNOWN_ERROR: {
    label: 'Chưa xác định (lỗi/quá thời gian)',
    className: 'border-amber-200 bg-amber-50 text-amber-900',
  },
  ACCOUNT_ACTION_REQUIRED: {
    label: 'Tài khoản hãng cần xử lý lại',
    className: 'border-rose-200 bg-rose-50 text-rose-800',
  },
};

const FORBIDDEN_LINKS = [
  { href: '/settings/carriers', label: 'Quản lý tài khoản hãng' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; data: LiveQuoteDataView; correlationId: string };

function LiveQuotesContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [originProvince, setOriginProvince] = useState('79');
  const [originDistrict, setOriginDistrict] = useState('760');
  const [originWard, setOriginWard] = useState('26734');
  const [destProvince, setDestProvince] = useState('01');
  const [destDistrict, setDestDistrict] = useState('001');
  const [destWard, setDestWard] = useState('00001');
  const [weightGram, setWeightGram] = useState('1000');
  const [lengthCm, setLengthCm] = useState('');
  const [widthCm, setWidthCm] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [declaredValueVnd, setDeclaredValueVnd] = useState('300000');
  const [codAmountVnd, setCodAmountVnd] = useState('300000');
  const [serviceCodes, setServiceCodes] = useState('');

  const [formError, setFormError] = useState<string | null>(null);
  const [view, setView] = useState<ViewState>({ kind: 'idle' });
  const [retryingAccountId, setRetryingAccountId] = useState<string | null>(null);
  const lastPayloadRef = useRef<LiveQuotePayload | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runFanOut = useCallback(
    async (payload: LiveQuotePayload) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setView({ kind: 'loading' });

      try {
        const res = await requestLiveQuotes(payload, ctrl.signal);
        if (!isCurrentSession(session)) return;
        setView({ kind: 'ready', data: res.data, correlationId: res.correlationId });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof LiveQuoteError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          setView({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống báo giá trực tiếp tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      }
    },
    [onSessionInvalid, token]
  );

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      setFormError(null);
      const built = buildLiveQuotePayload({
        originProvince,
        originDistrict,
        originWard,
        destProvince,
        destDistrict,
        destWard,
        weightGram,
        lengthCm,
        widthCm,
        heightCm,
        declaredValueVnd,
        codAmountVnd,
        serviceCodes,
      });
      if ('error' in built) {
        setFormError(built.error);
        return;
      }
      lastPayloadRef.current = built.payload;
      void runFanOut(built.payload);
    },
    [
      codAmountVnd,
      declaredValueVnd,
      destDistrict,
      destProvince,
      destWard,
      heightCm,
      lengthCm,
      originDistrict,
      originProvince,
      originWard,
      runFanOut,
      serviceCodes,
      weightGram,
      widthCm,
    ]
  );

  const handleRetryAccount = useCallback(
    async (accountId: string) => {
      const base = lastPayloadRef.current;
      if (!base) return;
      const session = beginLedgerSession(token);
      setRetryingAccountId(accountId);
      try {
        const res = await requestLiveQuotes({ ...base, account_ids: [accountId] });
        if (!isCurrentSession(session)) return;
        const updated = res.data.results[0];
        if (!updated) return;
        setView((prev) => {
          if (prev.kind !== 'ready') return prev;
          return {
            kind: 'ready',
            correlationId: res.correlationId,
            data: {
              ...prev.data,
              results: prev.data.results.map((item) =>
                item.carrier_account_id === accountId ? updated : item
              ),
            },
          };
        });
      } catch (err) {
        if (!isCurrentSession(session)) return;
        if (
          err instanceof LiveQuoteError &&
          (err.kind === 'session' || err.kind === 'stale-session')
        ) {
          onSessionInvalid(session, err.correlationId);
        }
      } finally {
        setRetryingAccountId(null);
      }
    },
    [onSessionInvalid, token]
  );

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="live-quote-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="live-quote-form-heading" className="text-base font-semibold text-slate-900">
          Thông số kiện hàng & tuyến vận chuyển
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Mỗi tài khoản hãng hợp lệ được hỏi song song trong ngân sách 8 giây; một hãng chậm hoặc
          lỗi sẽ được cô lập và không chặn kết quả của các hãng khác (BR-AVL-02).
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 md:grid-cols-2">
            <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-xs font-semibold text-slate-700">
                Nơi gửi (Mã GSO)
              </legend>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="lq-orig-prov" className="block text-xs text-slate-600">
                    Tỉnh gửi
                  </label>
                  <input
                    id="lq-orig-prov"
                    type="text"
                    value={originProvince}
                    onChange={(e) => setOriginProvince(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="lq-orig-dist" className="block text-xs text-slate-600">
                    Quận gửi
                  </label>
                  <input
                    id="lq-orig-dist"
                    type="text"
                    value={originDistrict}
                    onChange={(e) => setOriginDistrict(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="lq-orig-ward" className="block text-xs text-slate-600">
                    Phường gửi
                  </label>
                  <input
                    id="lq-orig-ward"
                    type="text"
                    value={originWard}
                    onChange={(e) => setOriginWard(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
                  />
                </div>
              </div>
            </fieldset>

            <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-xs font-semibold text-slate-700">
                Nơi nhận (Mã GSO)
              </legend>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="lq-dest-prov" className="block text-xs text-slate-600">
                    Tỉnh nhận
                  </label>
                  <input
                    id="lq-dest-prov"
                    type="text"
                    value={destProvince}
                    onChange={(e) => setDestProvince(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="lq-dest-dist" className="block text-xs text-slate-600">
                    Quận nhận
                  </label>
                  <input
                    id="lq-dest-dist"
                    type="text"
                    value={destDistrict}
                    onChange={(e) => setDestDistrict(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="lq-dest-ward" className="block text-xs text-slate-600">
                    Phường nhận
                  </label>
                  <input
                    id="lq-dest-ward"
                    type="text"
                    value={destWard}
                    onChange={(e) => setDestWard(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
                  />
                </div>
              </div>
            </fieldset>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <label htmlFor="lq-weight" className="block text-xs font-medium text-slate-700">
                Khối lượng (g)
              </label>
              <input
                id="lq-weight"
                type="text"
                inputMode="numeric"
                value={weightGram}
                onChange={(e) => setWeightGram(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="lq-declared" className="block text-xs font-medium text-slate-700">
                Khai giá (VND)
              </label>
              <input
                id="lq-declared"
                type="text"
                inputMode="numeric"
                value={declaredValueVnd}
                onChange={(e) => setDeclaredValueVnd(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="lq-cod" className="block text-xs font-medium text-slate-700">
                Thu hộ COD (VND)
              </label>
              <input
                id="lq-cod"
                type="text"
                inputMode="numeric"
                value={codAmountVnd}
                onChange={(e) => setCodAmountVnd(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="lq-length" className="block text-xs font-medium text-slate-700">
                Dài (cm)
              </label>
              <input
                id="lq-length"
                type="text"
                inputMode="numeric"
                value={lengthCm}
                onChange={(e) => setLengthCm(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="lq-width" className="block text-xs font-medium text-slate-700">
                Rộng (cm)
              </label>
              <input
                id="lq-width"
                type="text"
                inputMode="numeric"
                value={widthCm}
                onChange={(e) => setWidthCm(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="lq-height" className="block text-xs font-medium text-slate-700">
                Cao (cm)
              </label>
              <input
                id="lq-height"
                type="text"
                inputMode="numeric"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm text-slate-900"
              />
            </div>
          </div>

          <div>
            <label htmlFor="lq-services" className="block text-xs font-medium text-slate-700">
              Lọc mã dịch vụ (tùy chọn, ngăn cách bằng dấu phẩy)
            </label>
            <input
              id="lq-services"
              type="text"
              value={serviceCodes}
              onChange={(e) => setServiceCodes(e.target.value)}
              placeholder="Ví dụ: STANDARD, EXPRESS"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </div>

          {formError ? (
            <p role="alert" className="text-sm font-medium text-rose-700">
              {formError}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={view.kind === 'loading'}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Hỏi báo giá song song
          </button>
        </form>
      </section>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang hỏi song song tất cả tài khoản hãng hợp lệ (ngân sách 8 giây)..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền hỏi báo giá trực tiếp từ hãng vận chuyển."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể lấy báo giá trực tiếp"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={() => handleSubmit()}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Kết quả theo từng tài khoản hãng ({view.data.results.length})
            </h2>
            <CorrelationId value={view.correlationId} />
          </div>

          {view.data.truncated ? (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Cửa hàng có hơn 25 tài khoản hãng hợp lệ; hệ thống đã hỏi 25 tài khoản đầu tiên trong
              lượt này.
            </div>
          ) : null}

          {view.data.results.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-xs">
              Không có tài khoản hãng vận chuyển hợp lệ nào trong phạm vi của bạn.
            </div>
          ) : (
            <div className="space-y-4">
              {view.data.results.map((acct) => (
                <article
                  key={acct.carrier_account_id}
                  className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-slate-900">
                          {CARRIER_LABEL[acct.carrier_code]}
                        </h3>
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${AVAILABILITY_META[acct.availability].className}`}
                        >
                          {AVAILABILITY_META[acct.availability].label}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        Account: <span className="font-mono">{acct.carrier_account_id}</span> · Độ
                        trễ: {acct.latency_ms} ms
                        {acct.reason_code ? (
                          <>
                            {' '}
                            · Mã lý do: <span className="font-mono">{acct.reason_code}</span>
                          </>
                        ) : null}
                      </p>
                    </div>

                    {acct.availability === 'UNKNOWN_ERROR' ? (
                      <button
                        type="button"
                        disabled={retryingAccountId === acct.carrier_account_id}
                        onClick={() => {
                          void handleRetryAccount(acct.carrier_account_id);
                        }}
                        className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        {retryingAccountId === acct.carrier_account_id
                          ? 'Đang thử lại...'
                          : 'Thử hỏi lại tài khoản này'}
                      </button>
                    ) : null}
                  </div>

                  {acct.availability === 'AVAILABLE' && acct.options.length > 0 ? (
                    <ul className="mt-3 divide-y divide-slate-200 text-sm">
                      {acct.options.map((opt) => (
                        <li
                          key={opt.service_code}
                          className="flex flex-wrap items-center justify-between gap-2 py-2"
                        >
                          <div>
                            <span className="font-semibold text-slate-900">{opt.service_code}</span>
                            <span className="ml-2 text-xs text-slate-600">
                              SLA:{' '}
                              {opt.sla_days
                                ? `${opt.sla_days.min_days}–${opt.sla_days.max_days} ngày`
                                : 'Hãng không cam kết'}
                            </span>
                            {opt.expires_at ? (
                              <span className="ml-2 text-xs text-slate-600">
                                · Hết hạn: {formatTimestamp(opt.expires_at)}
                              </span>
                            ) : null}
                          </div>
                          <span className="text-base font-semibold text-slate-900">
                            {formatVnd(opt.total_fee_vnd)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : acct.availability === 'UNKNOWN_ERROR' ? (
                    <p className="mt-3 text-xs text-amber-900">
                      Hãng chưa kịp phản hồi hoặc gặp sự cố tạm thời — trạng thái này không có nghĩa
                      là tuyến bị từ chối. Bạn có thể thử hỏi lại riêng tài khoản này hoặc chọn
                      phương án từ hãng khác đang sẵn sàng.
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

export function LiveQuotesPanel() {
  return (
    <SessionScreen
      title="Hỏi báo giá trực tiếp song song"
      intro="Hỏi giá vận chuyển đồng thời trên tất cả tài khoản hãng hợp lệ với cô lập quá giờ từng hãng (SCR-QUOTE-01)."
    >
      {(token, onSessionInvalid) => (
        <LiveQuotesContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
