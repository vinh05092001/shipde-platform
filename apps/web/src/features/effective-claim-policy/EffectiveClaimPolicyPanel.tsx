'use client';

import type { ClaimPolicy } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { CARRIERS, CATEGORIES } from '@/features/claim-policies/claim-policies-api';
import {
  CARRIER_LABEL,
  CATEGORY_LABEL,
  EVIDENCE_LABEL,
  formatDate,
  formatTimestamp,
  TRIGGER_LABEL,
} from '@/features/claim-policies/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  buildEffectiveClaimPolicyQuery,
  type ClaimPolicyCarrier,
  type ClaimPolicyCategory,
  EffectiveClaimPolicyError,
  type EffectiveClaimPolicyQuery,
  fetchEffectiveClaimPolicy,
} from './effective-claim-policy-api';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/rates/claims', label: 'Về danh sách chính sách khiếu nại' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | {
      kind: 'not-approved';
      query: EffectiveClaimPolicyQuery;
      correlationId: string | null;
    }
  | {
      kind: 'conflict';
      query: EffectiveClaimPolicyQuery;
      correlationId: string | null;
    }
  | { kind: 'error'; message: string; correlationId: string | null }
  | {
      kind: 'ready';
      policy: ClaimPolicy;
      effectiveOn: string;
      correlationId: string;
    };

function EffectiveClaimPolicyContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrierCode, setCarrierCode] = useState<ClaimPolicyCarrier>('GHN');
  const [claimCategory, setClaimCategory] = useState<ClaimPolicyCategory>('LOST');
  const [onDate, setOnDate] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<string | null>(null);
  const invalidProps = (field: string) =>
    errorField === field
      ? { 'aria-invalid': true as const, 'aria-describedby': 'eff-claim-form-error' }
      : {};
  const [view, setView] = useState<ViewState>({ kind: 'idle' });

  const lastQueryRef = useRef<EffectiveClaimPolicyQuery | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runLookup = useCallback(
    async (query: EffectiveClaimPolicyQuery) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      lastQueryRef.current = query;
      setView({ kind: 'loading' });

      try {
        const res = await fetchEffectiveClaimPolicy(query, ctrl.signal);
        if (!isCurrentSession(session)) return;
        setView({
          kind: 'ready',
          policy: res.policy,
          effectiveOn: res.effectiveOn,
          correlationId: res.correlationId,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof EffectiveClaimPolicyError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'not-approved') {
            setView({ kind: 'not-approved', query, correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'conflict') {
            setView({ kind: 'conflict', query, correlationId: err.correlationId });
            return;
          }
          setView({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống tra cứu chính sách khiếu nại tạm thời không phản hồi.',
          correlationId: null,
        });
      }
    },
    [onSessionInvalid, token]
  );

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      setFormError(null);
      setErrorField(null);
      const built = buildEffectiveClaimPolicyQuery({
        carrierCode,
        claimCategory,
        on: onDate,
      });
      if ('error' in built) {
        setFormError(built.error);
        // The validator checks carrier, then claim category, then the optional date.
        const field = built.error.startsWith('Hãng')
          ? 'eff-claim-carrier'
          : built.error.startsWith('Loại')
            ? 'eff-claim-category'
            : 'eff-claim-on';
        setErrorField(field);
        document.getElementById(field)?.focus();
        return;
      }
      void runLookup(built.query);
    },
    [carrierCode, claimCategory, onDate, runLookup]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reconciliation/rates/claims"
          className="text-sm font-medium text-sky-700 underline hover:text-sky-900"
        >
          ← Danh sách chính sách khiếu nại
        </Link>
      </div>

      <section
        aria-labelledby="effective-claim-policy-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2
          id="effective-claim-policy-form-heading"
          className="text-base font-semibold text-slate-900"
        >
          Tra cứu phiên bản chính sách khiếu nại ĐÃ DUYỆT đang có hiệu lực
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Chỉ phiên bản đã phê duyệt (APPROVED) mới được dùng để tính hạn và chứng từ khiếu nại; bản
          nháp, chờ duyệt và bị từ chối không bao giờ được áp dụng. Bỏ trống ngày để kiểm tra theo
          ngày hôm nay giờ Việt Nam (Asia/Ho_Chi_Minh).
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="eff-claim-carrier"
                className="block text-sm font-medium text-slate-700"
              >
                Hãng vận chuyển
              </label>
              <select
                id="eff-claim-carrier"
                {...invalidProps('eff-claim-carrier')}
                value={carrierCode}
                onChange={(e) => {
                  setCarrierCode(e.target.value as ClaimPolicyCarrier);
                  if (errorField === 'eff-claim-carrier') setErrorField(null);
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {CARRIER_LABEL[code]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="eff-claim-category"
                className="block text-sm font-medium text-slate-700"
              >
                Loại khiếu nại
              </label>
              <select
                id="eff-claim-category"
                {...invalidProps('eff-claim-category')}
                value={claimCategory}
                onChange={(e) => {
                  setClaimCategory(e.target.value as ClaimPolicyCategory);
                  if (errorField === 'eff-claim-category') setErrorField(null);
                }}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {CATEGORY_LABEL[category]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="eff-claim-on" className="block text-sm font-medium text-slate-700">
                Ngày hiệu lực (tuỳ chọn, YYYY-MM-DD)
              </label>
              <input
                id="eff-claim-on"
                {...invalidProps('eff-claim-on')}
                type="text"
                value={onDate}
                onChange={(e) => {
                  setOnDate(e.target.value);
                  if (errorField === 'eff-claim-on') setErrorField(null);
                }}
                placeholder="Mặc định: hôm nay (VN)"
                autoComplete="off"
                spellCheck={false}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
          </div>

          {formError ? (
            <p id="eff-claim-form-error" role="alert" className="text-sm font-medium text-rose-700">
              {formError}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={view.kind === 'loading'}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Kiểm tra chính sách hiệu lực
          </button>
        </form>
      </section>

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang xác định phiên bản chính sách khiếu nại đã duyệt có hiệu lực..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'not-approved' ? (
        <section
          role="status"
          data-testid="state-rule-not-approved"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <h2 className="text-base font-semibold">Chưa có chính sách khiếu nại đã duyệt</h2>
          <p>
            Không tìm thấy phiên bản <strong>APPROVED</strong> cho{' '}
            <strong>{CARRIER_LABEL[view.query.carrierCode]}</strong> —{' '}
            <strong>{CATEGORY_LABEL[view.query.claimCategory]}</strong>
            {view.query.on ? ` vào ngày ${formatDate(view.query.on)}` : ' vào ngày hôm nay'}. Bản
            nháp, bản chờ duyệt và bản bị từ chối không bao giờ được áp dụng (BR-CLM-01).
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Link
              href="/reconciliation/rates/claims"
              className="font-medium text-amber-900 underline"
            >
              Mở danh sách chính sách khiếu nại để rà soát hoặc tạo bản nháp
            </Link>
            <CorrelationId value={view.correlationId} />
          </div>
        </section>
      ) : null}

      {view.kind === 'conflict' ? (
        <section
          role="alert"
          data-testid="state-policy-conflict"
          className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-950"
        >
          <h2 className="text-base font-semibold">Xung đột hiệu lực chính sách khiếu nại</h2>
          <p>
            Phát hiện nhiều hơn một phiên bản <strong>APPROVED</strong> của{' '}
            <strong>{CARRIER_LABEL[view.query.carrierCode]}</strong> —{' '}
            <strong>{CATEGORY_LABEL[view.query.claimCategory]}</strong> cùng phủ ngày tra cứu. Hệ
            thống không tự chọn thay để tránh sai hạn khiếu nại.
          </p>
          <CorrelationId value={view.correlationId} />
        </section>
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tra cứu chính sách khiếu nại hiệu lực"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={() => {
            if (lastQueryRef.current) void runLookup(lastQueryRef.current);
          }}
        />
      ) : null}

      {view.kind === 'ready' ? (
        <section
          aria-labelledby="effective-claim-policy-result-heading"
          data-testid="effective-claim-policy-result"
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="effective-claim-policy-result-heading"
                  className="text-lg font-semibold text-slate-900"
                >
                  {CARRIER_LABEL[view.policy.carrier_code]} —{' '}
                  {CATEGORY_LABEL[view.policy.claim_category]} (v{view.policy.version})
                </h2>
                <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                  ĐÃ DUYỆT (APPROVED)
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Ngày áp dụng (Asia/Ho_Chi_Minh):{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {formatDate(view.effectiveOn)}
                </span>{' '}
                (<span className="font-mono">{view.effectiveOn}</span>)
              </p>
            </div>
            <CorrelationId value={view.correlationId} />
          </div>

          <dl className="grid gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <dt className="text-xs font-medium text-emerald-800">Hạn nộp khiếu nại</dt>
              <dd className="mt-1 text-base font-semibold text-emerald-950">
                {view.policy.deadline_days} ngày lịch sau mốc{' '}
                {TRIGGER_LABEL[view.policy.trigger_event]}
              </dd>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-600">Khoảng hiệu lực (bao gồm)</dt>
              <dd className="mt-1 font-mono text-sm font-semibold text-slate-900">
                {formatDate(view.policy.effective_from)} –{' '}
                {view.policy.effective_to ? formatDate(view.policy.effective_to) : 'Không giới hạn'}
              </dd>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <dt className="text-xs font-medium text-slate-600">Mã phiên bản</dt>
              <dd className="mt-1 break-all font-mono text-xs text-slate-900">{view.policy.id}</dd>
            </div>
          </dl>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">Chứng từ bắt buộc</h3>
            <ul className="flex flex-wrap gap-2" data-testid="effective-evidence-list">
              {view.policy.evidence_requirements.map((code) => (
                <li
                  key={code}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800"
                >
                  {EVIDENCE_LABEL[code]}
                </li>
              ))}
            </ul>
          </div>

          <dl className="grid gap-3 border-t border-slate-200 pt-4 text-xs text-slate-700 sm:grid-cols-2">
            <div>
              <dt className="font-medium text-slate-500">Nguồn căn cứ hợp đồng</dt>
              <dd className="mt-0.5 break-words text-slate-900">{view.policy.source_reference}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Người phê duyệt & thời điểm</dt>
              <dd className="mt-0.5 font-mono text-slate-900">
                {view.policy.reviewed_by ?? '—'}
                {view.policy.reviewed_at ? ` · ${formatTimestamp(view.policy.reviewed_at)}` : ''}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}
    </div>
  );
}

export function EffectiveClaimPolicyPanel() {
  return (
    <SessionScreen
      title="Tra cứu chính sách khiếu nại hiệu lực"
      intro="Xác định chính xác một phiên bản chính sách khiếu nại APPROVED theo hãng vận chuyển, loại khiếu nại và ngày nghiệp vụ Việt Nam."
      navigation={<RatesTabs current="effective-claims" />}
    >
      {(token, onSessionInvalid) => (
        <EffectiveClaimPolicyContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
