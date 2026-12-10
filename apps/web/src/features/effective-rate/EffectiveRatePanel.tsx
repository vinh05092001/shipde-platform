'use client';

import type { RateEffectiveVersion } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { ArrowLeft, FileSearch, Search } from 'lucide-react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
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
    <div className="console-stack">
      <Link href="/reconciliation/rates/versions" className="btn-secondary self-start">
        <ArrowLeft size={16} aria-hidden="true" />
        Quản lý danh sách phiên bản bảng giá
      </Link>

      <SectionCard
        title="Kiểm tra bảng giá đã phê duyệt"
        description="Chỉ phiên bản đã phê duyệt mới có hiệu lực. Khi tra cứu theo thời điểm, hệ thống quy đổi sang ngày nghiệp vụ tại Việt Nam (UTC+07:00)."
      >
        <FilterBar
          label="Điều kiện tra cứu bảng giá"
          idPrefix="eff-rate"
          fields={[]}
          onChange={() => {}}
          onClear={() => {}}
          onSubmit={handleSubmit}
          showClear={false}
        >
          <div className="w-full min-w-0 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="eff-rate-account"
                  className="block text-sm font-medium text-(--text-secondary)"
                >
                  Tài khoản hãng
                </label>
                <CarrierAccountPicker
                  token={token}
                  id="eff-rate-account"
                  invalid={errorField === 'eff-rate-account'}
                  describedBy={
                    errorField === 'eff-rate-account' ? 'eff-rate-form-error' : undefined
                  }
                  value={carrierAccountId}
                  onChange={(value) => {
                    setCarrierAccountId(value);
                    if (errorField === 'eff-rate-account') setErrorField(null);
                  }}
                  placeholder="Nhập mã tài khoản hãng"
                  className="modern-input mt-1 block h-10 w-full rounded-md px-3"
                />
              </div>

              <div>
                <label
                  htmlFor="eff-rate-service"
                  className="block text-sm font-medium text-(--text-secondary)"
                >
                  Mã dịch vụ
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
                  placeholder="Nhập mã dịch vụ"
                  className="modern-input mt-1 block h-10 w-full rounded-md px-3 font-mono"
                />
              </div>
            </div>

            <fieldset className="space-y-3 rounded-lg border border-(--border-subtle) p-4">
              <legend className="px-1 text-xs font-semibold text-(--text-secondary)">
                Cách xác định ngày hiệu lực
              </legend>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="inline-flex items-center gap-2 text-(--text-primary)">
                  <input
                    type="radio"
                    name="rate-date-basis"
                    checked={basis === 'date'}
                    onChange={() => setBasis('date')}
                  />
                  Ngày nghiệp vụ
                </label>
                <label className="inline-flex items-center gap-2 text-(--text-primary)">
                  <input
                    type="radio"
                    name="rate-date-basis"
                    checked={basis === 'at'}
                    onChange={() => setBasis('at')}
                  />
                  Thời điểm theo giờ Việt Nam
                </label>
              </div>

              {basis === 'date' ? (
                <div>
                  <label
                    htmlFor="eff-rate-date"
                    className="block text-xs font-medium text-(--text-secondary)"
                  >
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
                    className="modern-input mt-1 block h-10 w-full max-w-xs rounded-md px-3 font-mono"
                  />
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="eff-rate-at"
                    className="block text-xs font-medium text-(--text-secondary)"
                  >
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
                    className="modern-input mt-1 block h-10 w-full max-w-md rounded-md px-3 font-mono"
                  />
                </div>
              )}
            </fieldset>

            {formError ? (
              <p
                id="eff-rate-form-error"
                role="alert"
                className="text-sm font-medium text-(--status-risk-text)"
              >
                {formError}
              </p>
            ) : null}

            <button
              type="submit"
              formNoValidate
              disabled={view.kind === 'loading'}
              className="btn-primary"
            >
              <Search size={16} aria-hidden="true" />
              Kiểm tra bảng giá hiệu lực
            </button>
          </div>
        </FilterBar>
      </SectionCard>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang xác định phiên bản bảng giá đã duyệt có hiệu lực..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <EmptyState
          kind="forbidden"
          testId="state-forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description="Vai trò của bạn chưa được cấp quyền xem bảng giá hợp đồng."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {FORBIDDEN_LINKS.map(({ href, label }) => (
                <Link key={href} href={href} className="btn-secondary">
                  {label}
                </Link>
              ))}
            </div>
          }
        >
          <CorrelationId value={view.correlationId} disclosure />
        </EmptyState>
      ) : null}

      {view.kind === 'error' ? (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Không thể tra cứu phiên bản bảng giá hiệu lực"
          description={view.message}
          action={
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                if (lastQueryRef.current) void runLookup(lastQueryRef.current);
              }}
            >
              Thử lại
            </button>
          }
        >
          <CorrelationId value={view.correlationId} disclosure />
        </EmptyState>
      ) : null}

      {view.kind === 'ready' ? (
        <SectionCard title="Kết quả tra cứu bảng giá">
          <div className="space-y-4">
            <StatusBadge
              tone={view.result.coverage === 'COVERED' ? 'ok' : 'warn'}
              label={
                view.result.coverage === 'COVERED'
                  ? 'Có bảng giá hiệu lực'
                  : 'Chưa có bảng giá hiệu lực'
              }
            />
            <p className="text-sm text-(--text-secondary)">
              Ngày áp dụng (giờ Việt Nam):{' '}
              <strong className="tabular-nums">{view.result.date}</strong> · Cơ sở:{' '}
              {view.result.basis === 'DATE' ? 'Ngày nghiệp vụ' : 'Thời điểm theo giờ Việt Nam'}
            </p>
            <p className="text-sm text-(--text-secondary)">
              Dịch vụ:{' '}
              {view.result.service_code === 'STANDARD' ? (
                'Tiêu chuẩn'
              ) : (
                <span className="break-all font-mono text-(--text-muted)">
                  {view.result.service_code}
                </span>
              )}
            </p>

            {view.result.coverage === 'COVERED' && view.result.version ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard
                  label="Phiên bản áp dụng"
                  value={`v${view.result.version.version}`}
                  tone="ok"
                />
                <StatCard
                  label="Hiệu lực từ (bao gồm)"
                  value={view.result.version.effective_from}
                />
                <StatCard
                  label="Hiệu lực đến (bao gồm)"
                  value={view.result.version.effective_to ?? 'Không giới hạn'}
                />
              </div>
            ) : (
              <EmptyState
                kind="filtered"
                variant="plain"
                title="Không có phiên bản đã phê duyệt cho ngày này"
                description="Kiểm toán cước chỉ mang tính tham khảo hoặc báo thiếu dữ liệu cho đến khi có phiên bản được phê duyệt."
              />
            )}

            <details className="text-xs text-(--text-secondary)">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <CorrelationId value={view.correlationId} />
              {view.result.version ? (
                <p>
                  Mã phiên bản:{' '}
                  <code className="break-all font-mono">{view.result.version.id}</code>
                </p>
              ) : null}
            </details>
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}

export function EffectiveRatePanel() {
  return (
    <SessionScreen
      title="Tra cứu phiên bản bảng giá hiệu lực"
      intro="Xác định phiên bản bảng giá đã phê duyệt theo ngày nghiệp vụ hoặc thời điểm tại Việt Nam."
      headerIcon={FileSearch}
      discloseReference
      navigation={<RatesTabs current="effective" />}
    >
      {(token, onSessionInvalid) => (
        <EffectiveRateContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
