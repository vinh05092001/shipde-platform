'use client';

import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CARRIER_LABEL } from '@/features/cod-ledger/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  buildLiveQuotePayload,
  type LiveQuoteField,
  type LiveQuoteDataView,
  LiveQuoteError,
  type LiveQuotePayload,
  type LiveQuoteResultView,
  requestLiveQuotes,
} from './live-quotes-api';
import { LiveQuoteOptionRow } from './NormalizedQuoteDetail';
import { availabilityGuidance, effectiveQuoteState } from './normalized-quote';

const AVAILABILITY_META: Record<
  LiveQuoteResultView['availability'],
  { label: string; className: string }
> = {
  AVAILABLE: {
    label: 'Có giá đặt đơn',
    className: 'badge-ok',
  },
  UNSUPPORTED: {
    label: 'Hãng không hỗ trợ tuyến/dịch vụ',
    className: 'badge-info',
  },
  UNKNOWN_ERROR: {
    label: 'Chưa xác định (lỗi/quá thời gian)',
    className: 'badge-warn',
  },
  ACCOUNT_ACTION_REQUIRED: {
    label: 'Tài khoản hãng cần xử lý lại',
    className: 'badge-risk',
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

interface AccountRetryError {
  message: string;
  correlationId: string | null;
}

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
  // Fields named by the last rejected submit; each mark clears once its value changes.
  const [rejected, setRejected] = useState<{ fields: LiveQuoteField[]; values: string[] } | null>(
    null
  );
  const current: Record<LiveQuoteField, string> = {
    originProvince,
    originDistrict,
    originWard,
    destProvince,
    destDistrict,
    destWard,
    weightGram,
    declaredValueVnd,
    codAmountVnd,
    lengthCm,
    widthCm,
    heightCm,
    serviceCodes,
  };
  const fieldMarks = (key: LiveQuoteField) => {
    const at = rejected ? rejected.fields.indexOf(key) : -1;
    return rejected && at >= 0 && rejected.values[at] === current[key]
      ? { 'aria-invalid': true as const, 'aria-describedby': FORM_ERROR_ID }
      : { 'aria-invalid': undefined, 'aria-describedby': undefined };
  };
  const [view, setView] = useState<ViewState>({ kind: 'idle' });
  const [retryingAccountId, setRetryingAccountId] = useState<string | null>(null);
  const [retryErrors, setRetryErrors] = useState<Record<string, AccountRetryError>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const lastPayloadRef = useRef<LiveQuotePayload | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const retryAbortRef = useRef<AbortController | null>(null);
  const prevTokenRef = useRef<string>(token);

  useEffect(() => {
    if (prevTokenRef.current !== token) {
      prevTokenRef.current = token;
      abortRef.current?.abort();
      retryAbortRef.current?.abort();
      lastPayloadRef.current = null;
      setView({ kind: 'idle' });
      setRetryingAccountId(null);
      setRetryErrors({});
    }
  }, [token]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      retryAbortRef.current?.abort();
    },
    []
  );

  const hasActiveNormalizedQuote = useMemo(() => {
    if (view.kind !== 'ready') return false;
    return view.data.results.some((acct) =>
      acct.options.some(
        (opt) => opt.normalized && effectiveQuoteState(opt.normalized, nowMs) === 'AVAILABLE'
      )
    );
  }, [nowMs, view]);

  useEffect(() => {
    if (!hasActiveNormalizedQuote) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [hasActiveNormalizedQuote]);

  const runFanOut = useCallback(
    async (payload: LiveQuotePayload) => {
      abortRef.current?.abort();
      retryAbortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setRetryingAccountId(null);
      setRetryErrors({});
      setView({ kind: 'loading' });

      try {
        const res = await requestLiveQuotes(payload, ctrl.signal, token);
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
        setNowMs(Date.now());
        setView({ kind: 'ready', data: res.data, correlationId: res.correlationId });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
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
      setRejected(null);
      const form = {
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
      };
      const built = buildLiveQuotePayload(form);
      if ('error' in built) {
        setFormError(built.error);
        setRejected({ fields: built.fields, values: built.fields.map((key) => form[key]) });
        const first = built.fields[0];
        if (first) document.getElementById(FIELD_IDS[first])?.focus();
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
      retryAbortRef.current?.abort();
      const ctrl = new AbortController();
      retryAbortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setRetryingAccountId(accountId);
      setRetryErrors((prev) => {
        if (!prev[accountId]) return prev;
        const next = { ...prev };
        delete next[accountId];
        return next;
      });
      try {
        const res = await requestLiveQuotes(
          { ...base, account_ids: [accountId] },
          ctrl.signal,
          token
        );
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
        const updated = res.data.results[0];
        if (!updated) {
          setRetryErrors((prev) => ({
            ...prev,
            [accountId]: {
              message: 'Không tìm thấy kết quả mới cho tài khoản hãng này trong phạm vi hiện tại.',
              correlationId: res.correlationId,
            },
          }));
          return;
        }
        setNowMs(Date.now());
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
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
        if (err instanceof LiveQuoteError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          setRetryErrors((prev) => ({
            ...prev,
            [accountId]: { message: err.message, correlationId: err.correlationId },
          }));
          return;
        }
        setRetryErrors((prev) => ({
          ...prev,
          [accountId]: {
            message: 'Chưa thể làm mới báo giá cho tài khoản này. Vui lòng thử lại.',
            correlationId: null,
          },
        }));
      } finally {
        if (retryAbortRef.current === ctrl) {
          retryAbortRef.current = null;
          setRetryingAccountId(null);
        }
      }
    },
    [onSessionInvalid, token]
  );

  return (
    <div className="space-y-6">
      <nav
        aria-label="Điều hướng báo giá vận chuyển"
        className="flex flex-wrap items-center gap-4 text-sm"
      >
        <Link href="/shipping-options/compare" className="text-(--text-secondary) underline">
          So sánh báo giá trực tiếp
        </Link>
        <Link href="/shipping-options/serviceability" className="text-(--text-secondary) underline">
          Kiểm tra khả năng phục vụ
        </Link>
        <Link href="/settings/carriers" className="text-(--text-secondary) underline">
          Quản lý tài khoản hãng
        </Link>
      </nav>

      <section aria-labelledby="live-quote-form-heading" className="modern-card p-4 sm:p-5">
        <h2 id="live-quote-form-heading" className="text-base font-semibold text-(--text-primary)">
          Thông số kiện hàng & tuyến vận chuyển
        </h2>
        <p className="mt-1 text-xs text-(--text-secondary)">
          Mỗi tài khoản hãng hợp lệ được hỏi song song trong ngân sách 8 giây; một hãng chậm hoặc
          lỗi sẽ được cô lập và không chặn kết quả của các hãng khác.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 md:grid-cols-2">
            <fieldset className="space-y-2 rounded-lg border border-(--border-subtle) p-3.5">
              <legend className="px-1 text-xs font-semibold text-(--text-primary)">
                Nơi gửi (Mã GSO)
              </legend>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label htmlFor="lq-orig-prov" className="block text-xs text-(--text-secondary)">
                    Tỉnh gửi
                  </label>
                  <input
                    id="lq-orig-prov"
                    {...fieldMarks('originProvince')}
                    type="text"
                    value={originProvince}
                    onChange={(e) => setOriginProvince(e.target.value)}
                    className="modern-input mt-1 px-2.5 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="lq-orig-dist" className="block text-xs text-(--text-secondary)">
                    Quận gửi
                  </label>
                  <input
                    id="lq-orig-dist"
                    {...fieldMarks('originDistrict')}
                    type="text"
                    value={originDistrict}
                    onChange={(e) => setOriginDistrict(e.target.value)}
                    className="modern-input mt-1 px-2.5 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="lq-orig-ward" className="block text-xs text-(--text-secondary)">
                    Phường gửi
                  </label>
                  <input
                    id="lq-orig-ward"
                    {...fieldMarks('originWard')}
                    type="text"
                    value={originWard}
                    onChange={(e) => setOriginWard(e.target.value)}
                    className="modern-input mt-1 px-2.5 py-2 font-mono text-sm"
                  />
                </div>
              </div>
            </fieldset>

            <fieldset className="space-y-2 rounded-lg border border-(--border-subtle) p-3.5">
              <legend className="px-1 text-xs font-semibold text-(--text-primary)">
                Nơi nhận (Mã GSO)
              </legend>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label htmlFor="lq-dest-prov" className="block text-xs text-(--text-secondary)">
                    Tỉnh nhận
                  </label>
                  <input
                    id="lq-dest-prov"
                    {...fieldMarks('destProvince')}
                    type="text"
                    value={destProvince}
                    onChange={(e) => setDestProvince(e.target.value)}
                    className="modern-input mt-1 px-2.5 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="lq-dest-dist" className="block text-xs text-(--text-secondary)">
                    Quận nhận
                  </label>
                  <input
                    id="lq-dest-dist"
                    {...fieldMarks('destDistrict')}
                    type="text"
                    value={destDistrict}
                    onChange={(e) => setDestDistrict(e.target.value)}
                    className="modern-input mt-1 px-2.5 py-2 font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="lq-dest-ward" className="block text-xs text-(--text-secondary)">
                    Phường nhận
                  </label>
                  <input
                    id="lq-dest-ward"
                    {...fieldMarks('destWard')}
                    type="text"
                    value={destWard}
                    onChange={(e) => setDestWard(e.target.value)}
                    className="modern-input mt-1 px-2.5 py-2 font-mono text-sm"
                  />
                </div>
              </div>
            </fieldset>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <label
                htmlFor="lq-weight"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Khối lượng (g)
              </label>
              <input
                id="lq-weight"
                {...fieldMarks('weightGram')}
                type="text"
                inputMode="numeric"
                value={weightGram}
                onChange={(e) => setWeightGram(e.target.value)}
                className="modern-input mt-1 px-2.5 py-2 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="lq-declared"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Khai giá (VND)
              </label>
              <input
                id="lq-declared"
                {...fieldMarks('declaredValueVnd')}
                type="text"
                inputMode="numeric"
                value={declaredValueVnd}
                onChange={(e) => setDeclaredValueVnd(e.target.value)}
                className="modern-input mt-1 px-2.5 py-2 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="lq-cod" className="block text-xs font-medium text-(--text-secondary)">
                Thu hộ COD (VND)
              </label>
              <input
                id="lq-cod"
                {...fieldMarks('codAmountVnd')}
                type="text"
                inputMode="numeric"
                value={codAmountVnd}
                onChange={(e) => setCodAmountVnd(e.target.value)}
                className="modern-input mt-1 px-2.5 py-2 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="lq-length"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Dài (cm)
              </label>
              <input
                id="lq-length"
                {...fieldMarks('lengthCm')}
                type="text"
                inputMode="numeric"
                value={lengthCm}
                onChange={(e) => setLengthCm(e.target.value)}
                className="modern-input mt-1 px-2.5 py-2 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="lq-width"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Rộng (cm)
              </label>
              <input
                id="lq-width"
                {...fieldMarks('widthCm')}
                type="text"
                inputMode="numeric"
                value={widthCm}
                onChange={(e) => setWidthCm(e.target.value)}
                className="modern-input mt-1 px-2.5 py-2 font-mono text-sm tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="lq-height"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Cao (cm)
              </label>
              <input
                id="lq-height"
                {...fieldMarks('heightCm')}
                type="text"
                inputMode="numeric"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
                className="modern-input mt-1 px-2.5 py-2 font-mono text-sm tabular-nums"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="lq-services"
              className="block text-xs font-medium text-(--text-secondary)"
            >
              Lọc mã dịch vụ (tùy chọn, ngăn cách bằng dấu phẩy)
            </label>
            <input
              id="lq-services"
              {...fieldMarks('serviceCodes')}
              type="text"
              value={serviceCodes}
              onChange={(e) => setServiceCodes(e.target.value)}
              placeholder="Ví dụ: STANDARD, EXPRESS"
              className="modern-input mt-1 px-3 py-2 text-sm"
            />
          </div>

          {formError ? (
            <p
              id={FORM_ERROR_ID}
              role="alert"
              className="text-sm font-medium text-(--status-risk-text)"
            >
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-(--text-secondary)">
              Thành phần phí, tình trạng VAT, SLA, khung lấy hàng và thời hạn báo giá được hiển thị
              nguyên trạng.
            </p>
            <button type="submit" disabled={view.kind === 'loading'} className="btn-primary">
              Hỏi báo giá song song
            </button>
          </div>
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
        <section className="space-y-4" aria-labelledby="live-quote-results-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="live-quote-results-heading"
              className="text-base font-semibold text-(--text-primary)"
            >
              Kết quả theo từng tài khoản hãng ({view.data.results.length})
            </h2>
            <CorrelationId value={view.correlationId} />
          </div>

          {view.data.truncated ? (
            <div
              role="note"
              className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) px-4 py-3 text-sm text-(--status-warn-text)"
            >
              Cửa hàng có hơn 25 tài khoản hãng hợp lệ; hệ thống đã hỏi 25 tài khoản đầu tiên trong
              lượt này.
            </div>
          ) : null}

          {view.data.results.length === 0 ? (
            <div className="modern-card space-y-2 p-5 text-sm text-(--text-secondary)">
              <p>Không có tài khoản hãng vận chuyển hợp lệ nào trong phạm vi của bạn.</p>
              <Link href="/settings/carriers" className="btn-secondary inline-flex text-xs">
                Mở cấu hình tài khoản hãng
              </Link>
            </div>
          ) : (
            <div className="space-y-4">
              {view.data.results.map((acct) => {
                const carrierLabel = CARRIER_LABEL[acct.carrier_code];
                const guidance = availabilityGuidance(acct.availability, acct.reason_code);
                const accountRetryError = retryErrors[acct.carrier_account_id] ?? null;
                const firstNormalizedIndex = acct.options.findIndex((o) => Boolean(o.normalized));

                return (
                  <article
                    key={acct.carrier_account_id}
                    data-testid={`quote-account-${acct.carrier_account_id}`}
                    className="modern-card p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-(--border-subtle) pb-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-(--text-primary)">
                            {carrierLabel}
                          </h3>
                          <span className={AVAILABILITY_META[acct.availability].className}>
                            {AVAILABILITY_META[acct.availability].label}
                          </span>
                        </div>
                        <p className="text-xs text-(--text-secondary)">
                          Tài khoản:{' '}
                          <span className="font-mono break-all">{acct.carrier_account_id}</span> ·
                          Độ trễ: <span className="tabular-nums">{acct.latency_ms} ms</span>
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
                          className="btn-secondary min-h-10 px-3 py-2 text-xs"
                        >
                          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                          {retryingAccountId === acct.carrier_account_id
                            ? 'Đang thử lại...'
                            : 'Thử hỏi lại tài khoản này'}
                        </button>
                      ) : null}
                    </div>

                    {accountRetryError ? (
                      <div
                        role="alert"
                        className="mt-3 space-y-1 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) px-3.5 py-2.5 text-xs text-(--status-risk-text)"
                      >
                        <p className="font-medium">{accountRetryError.message}</p>
                        <CorrelationId value={accountRetryError.correlationId} />
                      </div>
                    ) : null}

                    {acct.availability === 'AVAILABLE' ? (
                      acct.options.length > 0 ? (
                        <ul className="mt-1 divide-y divide-(--border-subtle) text-sm">
                          {acct.options.map((opt, idx) => (
                            <LiveQuoteOptionRow
                              key={`${acct.carrier_account_id}-${opt.service_code}`}
                              carrierLabel={carrierLabel}
                              option={opt}
                              nowMs={nowMs}
                              defaultExpanded={idx === firstNormalizedIndex}
                              retrying={retryingAccountId === acct.carrier_account_id}
                              onRefreshAccount={() => {
                                void handleRetryAccount(acct.carrier_account_id);
                              }}
                            />
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-3 text-xs text-(--text-secondary)">
                          Tài khoản hãng phản hồi sẵn sàng nhưng chưa trả về phương án dịch vụ phù
                          hợp.
                        </p>
                      )
                    ) : guidance ? (
                      <div className="mt-3 space-y-2">
                        <p
                          className={
                            acct.availability === 'UNKNOWN_ERROR'
                              ? 'text-xs text-(--status-warn-text)'
                              : acct.availability === 'ACCOUNT_ACTION_REQUIRED'
                                ? 'text-xs text-(--status-risk-text)'
                                : 'text-xs text-(--text-secondary)'
                          }
                        >
                          {guidance}
                        </p>
                        {acct.availability === 'ACCOUNT_ACTION_REQUIRED' ? (
                          <Link
                            href="/settings/carriers"
                            className="btn-secondary inline-flex min-h-10 text-xs"
                          >
                            Kiểm tra tài khoản hãng
                          </Link>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

const FIELD_IDS: Record<LiveQuoteField, string> = {
  originProvince: 'lq-orig-prov',
  originDistrict: 'lq-orig-dist',
  originWard: 'lq-orig-ward',
  destProvince: 'lq-dest-prov',
  destDistrict: 'lq-dest-dist',
  destWard: 'lq-dest-ward',
  weightGram: 'lq-weight',
  declaredValueVnd: 'lq-declared',
  codAmountVnd: 'lq-cod',
  lengthCm: 'lq-length',
  widthCm: 'lq-width',
  heightCm: 'lq-height',
  serviceCodes: 'lq-services',
};

const FORM_ERROR_ID = 'lq-form-error';

export function LiveQuotesPanel() {
  return (
    <SessionScreen
      title="Hỏi báo giá trực tiếp song song"
      intro="Hỏi giá vận chuyển đồng thời trên tất cả tài khoản hãng hợp lệ với phân tách phí chuẩn hóa, tình trạng VAT, SLA, khung lấy hàng và hiệu lực báo giá."
    >
      {(token, onSessionInvalid) => (
        <LiveQuotesContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
