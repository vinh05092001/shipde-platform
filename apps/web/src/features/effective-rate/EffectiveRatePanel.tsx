'use client';

import type { RateEffectiveVersion } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CarrierAccountPicker } from '@/features/carriers/accounts/CarrierAccountPicker';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  buildEffectiveRateQuery,
  EffectiveRateError,
  type EffectiveRateQuery,
  fetchEffectiveRateVersion,
} from './effective-rate-api';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/rates/versions', label: 'Về phiên bản bảng giá' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; result: RateEffectiveVersion; correlationId: string };

function EffectiveRateContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [serviceCode, setServiceCode] = useState('STANDARD');
  const [basis, setBasis] = useState<'date' | 'at'>('date');
  const [dateValue, setDateValue] = useState('2026-12-06');
  const [atValue, setAtValue] = useState('2026-12-05T17:00:00Z');
  const [formError, setFormError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<string | null>(null);
  const invalidProps = (field: string) =>
    errorField === field
      ? { 'aria-invalid': true as const, 'aria-describedby': 'eff-rate-form-error' }
      : {};
  const [view, setView] = useState<ViewState>({ kind: 'idle' });

  const lastQueryRef = useRef<EffectiveRateQuery | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runLookup = useCallback(
    async (query: EffectiveRateQuery) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      lastQueryRef.current = query;
      setView({ kind: 'loading' });

      try {
        const res = await fetchEffectiveRateVersion(query, ctrl.signal);
        if (!isCurrentSession(session)) return;
        setView({ kind: 'ready', result: res.result, correlationId: res.correlationId });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof EffectiveRateError) {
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
          message: 'Hệ thống tra cứu bảng giá hiệu lực tạm thời không phản hồi.',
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
      setErrorField(null);
      const built = buildEffectiveRateQuery({
        carrierAccountId,
        serviceCode,
        basis,
        value: basis === 'date' ? dateValue : atValue,
      });
      if ('error' in built) {
        setFormError(built.error);
        // The validator checks account, then service code, then the date or instant.
        const field = built.error.startsWith('Mã tài khoản')
          ? 'eff-rate-account'
          : built.error.startsWith('Mã dịch vụ')
            ? 'eff-rate-service'
            : basis === 'date'
              ? 'eff-rate-date'
              : 'eff-rate-at';
        setErrorField(field);
        document.getElementById(field)?.focus();
        return;
      }
      void runLookup(built.query);
    },
    [atValue, basis, carrierAccountId, dateValue, runLookup, serviceCode]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reconciliation/rates/versions"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Quản lý danh sách phiên bản bảng giá
        </Link>
      </div>

      <section
        aria-labelledby="effective-rate-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="effective-rate-form-heading" className="text-base font-semibold text-slate-900">
          Kiểm tra phiên bản bảng giá APPROVED đang có hiệu lực
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Chỉ phiên bản đã phê duyệt (APPROVED) mới được chọn; bản nháp, chờ duyệt và bị từ chối
          không bao giờ có hiệu lực. Nếu tra cứu theo thời điểm RFC 3339, hệ thống quy đổi sang ngày
          lịch Việt Nam (UTC+07:00).
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="eff-rate-account"
                className="block text-sm font-medium text-slate-700"
              >
                Tài khoản hãng
              </label>
              <CarrierAccountPicker
                token={token}
                id="eff-rate-account"
                invalid={errorField === 'eff-rate-account'}
                describedBy={errorField === 'eff-rate-account' ? 'eff-rate-form-error' : undefined}
                value={carrierAccountId}
                onChange={(value) => {
                  setCarrierAccountId(value);
                  if (errorField === 'eff-rate-account') setErrorField(null);
                }}
                placeholder="11111111-1111-4111-8111-111111111111"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="eff-rate-service"
                className="block text-sm font-medium text-slate-700"
              >
                Mã dịch vụ (Service Code)
              </label>
              <input
                id="eff-rate-service"
                {...invalidProps('eff-rate-service')}
                type="text"
                value={serviceCode}
                onChange={(e) => {
                  setServiceCode(e.target.value);
                  if (errorField === 'eff-rate-service') setErrorField(null);
                }}
                placeholder="STANDARD"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-slate-200 p-4">
            <legend className="px-1 text-xs font-semibold text-slate-700">
              Cơ sở xác định ngày hiệu lực (chọn đúng 1)
            </legend>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="inline-flex items-center gap-2 text-slate-800">
                <input
                  type="radio"
                  name="rate-date-basis"
                  checked={basis === 'date'}
                  onChange={() => setBasis('date')}
                />
                Ngày lịch nghiệp vụ (`date`)
              </label>
              <label className="inline-flex items-center gap-2 text-slate-800">
                <input
                  type="radio"
                  name="rate-date-basis"
                  checked={basis === 'at'}
                  onChange={() => setBasis('at')}
                />
                Thời điểm RFC 3339 (`at` → quy đổi giờ Việt Nam UTC+07:00)
              </label>
            </div>

            {basis === 'date' ? (
              <div>
                <label htmlFor="eff-rate-date" className="block text-xs font-medium text-slate-700">
                  Ngày nghiệp vụ (YYYY-MM-DD)
                </label>
                <input
                  id="eff-rate-date"
                  {...invalidProps('eff-rate-date')}
                  type="text"
                  value={dateValue}
                  onChange={(e) => {
                    setDateValue(e.target.value);
                    if (errorField === 'eff-rate-date') setErrorField(null);
                  }}
                  className="mt-1 block w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm text-slate-900"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="eff-rate-at" className="block text-xs font-medium text-slate-700">
                  Thời điểm RFC 3339 (có múi giờ)
                </label>
                <input
                  id="eff-rate-at"
                  {...invalidProps('eff-rate-at')}
                  type="text"
                  value={atValue}
                  onChange={(e) => {
                    setAtValue(e.target.value);
                    if (errorField === 'eff-rate-at') setErrorField(null);
                  }}
                  className="mt-1 block w-full max-w-md rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm text-slate-900"
                />
              </div>
            )}
          </fieldset>

          {formError ? (
            <p id="eff-rate-form-error" role="alert" className="text-sm font-medium text-rose-700">
              {formError}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={view.kind === 'loading'}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Kiểm tra bảng giá hiệu lực
          </button>
        </form>
      </section>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang xác định phiên bản bảng giá đã duyệt có hiệu lực..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem bảng giá hợp đồng."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tra cứu phiên bản bảng giá hiệu lực"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={() => {
            if (lastQueryRef.current) void runLookup(lastQueryRef.current);
          }}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section
          aria-labelledby="effective-rate-result-heading"
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="effective-rate-result-heading"
                  className="text-lg font-semibold text-slate-900"
                >
                  Kết quả phủ hiệu lực — {view.result.service_code}
                </h2>
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                    view.result.coverage === 'COVERED'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  {view.result.coverage === 'COVERED'
                    ? 'ĐƯỢC PHỦ (COVERED)'
                    : 'CHƯA PHỦ (UNCOVERED)'}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Ngày áp dụng (giờ Việt Nam):{' '}
                <span className="font-mono font-semibold text-slate-900">{view.result.date}</span> ·
                Cơ sở: <span className="font-mono">{view.result.basis}</span>
              </p>
            </div>
            <CorrelationId value={view.correlationId} />
          </div>

          {view.result.coverage === 'COVERED' && view.result.version ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
                <p className="text-xs font-medium text-emerald-800">Phiên bản APPROVED áp dụng</p>
                <p className="mt-1 text-xl font-semibold text-emerald-900">
                  v{view.result.version.version}
                </p>
                <p className="mt-1 break-all font-mono text-xs text-emerald-800">
                  {view.result.version.id}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Hiệu lực từ (bao gồm)</p>
                <p className="mt-1 font-mono text-base font-semibold text-slate-900">
                  {view.result.version.effective_from}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <p className="text-xs font-medium text-slate-600">Hiệu lực đến (bao gồm)</p>
                <p className="mt-1 font-mono text-base font-semibold text-slate-900">
                  {view.result.version.effective_to ?? 'Không giới hạn (mở)'}
                </p>
              </div>
            </div>
          ) : (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            >
              Khoảng trống hiệu lực (UNCOVERED — BR-RATE-02): chưa có phiên bản bảng giá APPROVED
              nào phủ ngày <span className="font-mono font-semibold">{view.result.date}</span> cho
              dịch vụ <span className="font-mono font-semibold">{view.result.service_code}</span>.
              Mọi kiểm toán cước trên ngày này sẽ ở trạng thái thiếu dữ liệu/tham khảo cho tới khi
              có phiên bản được phê duyệt.
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}

export function EffectiveRatePanel() {
  return (
    <SessionScreen
      title="Tra cứu phiên bản bảng giá hiệu lực"
      intro="Xác định chính xác một phiên bản bảng giá APPROVED không chồng lấn theo ngày nghiệp vụ hoặc thời điểm Việt Nam."
      navigation={<RatesTabs current="effective" />}
    >
      {(token, onSessionInvalid) => (
        <EffectiveRateContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
