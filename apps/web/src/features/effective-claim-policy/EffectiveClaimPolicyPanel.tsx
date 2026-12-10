'use client';

import type { ClaimPolicy } from '@shipde/contracts';
import Link from 'next/link';
import { CalendarCheck } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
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
          className="text-sm font-medium text-(--text-primary) underline hover:text-(--text-primary)"
        >
          ← Danh sách chính sách khiếu nại
        </Link>
      </div>

      <SectionCard ariaLabel="Tra cứu phiên bản chính sách khiếu nại ĐÃ DUYỆT đang có hiệu lực">
        <h2
          id="effective-claim-policy-form-heading"
          className="text-base font-semibold text-(--text-primary)"
        >
          Tra cứu phiên bản chính sách khiếu nại ĐÃ DUYỆT đang có hiệu lực
        </h2>
        <p className="mt-1 text-xs text-(--text-secondary)">
          Chỉ phiên bản đã phê duyệt mới được dùng để tính hạn và chứng từ khiếu nại; bản nháp, chờ
          duyệt và bị từ chối không bao giờ được áp dụng. Bỏ trống ngày để kiểm tra theo ngày hôm
          nay giờ Việt Nam (Asia/Ho_Chi_Minh).
        </p>

        <FilterBar
          label="Tra cứu chính sách khiếu nại hiệu lực"
          idPrefix="effective-claim-policy-filter"
          fields={[]}
          onChange={() => undefined}
          onClear={() => undefined}
          onSubmit={handleSubmit}
          className="mt-4"
        >
          <div className="w-full space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="eff-claim-carrier"
                  className="block text-sm font-medium text-(--text-secondary)"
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
                  className="mt-1 block w-full rounded-lg border border-(--border-subtle) bg-(--bg-card) px-3 py-2 text-sm text-(--text-primary)"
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
                  className="block text-sm font-medium text-(--text-secondary)"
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
                  className="mt-1 block w-full rounded-lg border border-(--border-subtle) bg-(--bg-card) px-3 py-2 text-sm text-(--text-primary)"
                >
                  {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {CATEGORY_LABEL[category]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="eff-claim-on"
                  className="block text-sm font-medium text-(--text-secondary)"
                >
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
                  className="mt-1 block w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm text-(--text-primary)"
                />
              </div>
            </div>

            {formError ? (
              <p
                id="eff-claim-form-error"
                role="alert"
                className="text-sm font-medium text-(--status-risk-text)"
              >
                {formError}
              </p>
            ) : null}

            <button type="submit" disabled={view.kind === 'loading'} className="btn-primary">
              Kiểm tra chính sách hiệu lực
            </button>
          </div>
        </FilterBar>
      </SectionCard>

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
        <EmptyState
          kind="filtered"
          title="Chưa có chính sách khiếu nại đã duyệt"
          testId="state-rule-not-approved"
        >
          <p>
            Không tìm thấy phiên bản đã duyệt cho{' '}
            <strong>{CARRIER_LABEL[view.query.carrierCode]}</strong> —{' '}
            <strong>{CATEGORY_LABEL[view.query.claimCategory]}</strong>
            {view.query.on ? ` vào ngày ${formatDate(view.query.on)}` : ' vào ngày hôm nay'}.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <Link
              href="/reconciliation/rates/claims"
              className="font-medium text-(--status-warn-text) underline"
            >
              Mở danh sách chính sách khiếu nại để rà soát hoặc tạo bản nháp
            </Link>
            <CorrelationId disclosure value={view.correlationId} />
          </div>
        </EmptyState>
      ) : null}

      {view.kind === 'conflict' ? (
        <section
          role="alert"
          data-testid="state-policy-conflict"
          className="space-y-2 rounded-xl border border-(--status-risk-text) bg-(--bg-subtle) p-5 text-sm text-(--status-risk-text)"
        >
          <h2 className="text-base font-semibold">Xung đột hiệu lực chính sách khiếu nại</h2>
          <p>
            Phát hiện nhiều hơn một phiên bản đã duyệt của{' '}
            <strong>{CARRIER_LABEL[view.query.carrierCode]}</strong> —{' '}
            <strong>{CATEGORY_LABEL[view.query.claimCategory]}</strong> cùng phủ ngày tra cứu. Hệ
            thống không tự chọn thay để tránh sai hạn khiếu nại.
          </p>
          <CorrelationId disclosure value={view.correlationId} />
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
        <SectionCard testId="effective-claim-policy-result" flush>
          <div
            role="region"
            aria-labelledby="effective-claim-policy-result-heading"
            className="space-y-5 p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-(--border-subtle) pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="effective-claim-policy-result-heading"
                    className="text-lg font-semibold text-(--text-primary)"
                  >
                    {CARRIER_LABEL[view.policy.carrier_code]} —{' '}
                    {CATEGORY_LABEL[view.policy.claim_category]} (v{view.policy.version})
                  </h2>
                  <StatusBadge tone="ok" label="Đã duyệt" />
                </div>
                <p className="mt-1 text-xs text-(--text-secondary)">
                  Ngày áp dụng (Asia/Ho_Chi_Minh):{' '}
                  <span className="font-mono font-semibold text-(--text-primary)">
                    {formatDate(view.effectiveOn)}
                  </span>{' '}
                  (<span className="font-mono">{view.effectiveOn}</span>)
                </p>
              </div>
              <CorrelationId disclosure value={view.correlationId} />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <StatCard
                label="Hạn nộp khiếu nại"
                value={`${view.policy.deadline_days} ngày lịch sau mốc ${TRIGGER_LABEL[view.policy.trigger_event]}`}
                tone={view.policy.deadline_days === 0 ? 'neutral' : 'ok'}
                icon={CalendarCheck}
              />
              <div className="min-w-0">
                <p className="console-label text-(--text-secondary)">Khoảng hiệu lực (bao gồm)</p>
                <p className="mt-1 tabular-nums font-semibold text-(--text-primary)">
                  {formatDate(view.policy.effective_from)} –{' '}
                  {view.policy.effective_to
                    ? formatDate(view.policy.effective_to)
                    : 'Không giới hạn'}
                </p>
              </div>
            </div>
            <details className="text-meta text-(--text-secondary)">
              <summary className="cursor-pointer">Mã phiên bản (chi tiết kỹ thuật)</summary>
              <code className="break-all">{view.policy.id}</code>
            </details>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-(--text-primary)">Chứng từ bắt buộc</h3>
              <ul className="flex flex-wrap gap-2" data-testid="effective-evidence-list">
                {view.policy.evidence_requirements.map((code) => (
                  <li
                    key={code}
                    className="rounded-md border border-(--border-subtle) bg-(--bg-subtle) px-2.5 py-1 text-xs font-medium text-(--text-primary)"
                  >
                    {EVIDENCE_LABEL[code]}
                  </li>
                ))}
              </ul>
            </div>

            <dl className="grid gap-3 border-t border-(--border-subtle) pt-4 text-xs text-(--text-secondary) sm:grid-cols-2">
              <div>
                <dt className="font-medium text-(--text-secondary)">Nguồn căn cứ hợp đồng</dt>
                <dd className="mt-0.5 break-words text-(--text-primary)">
                  {view.policy.source_reference}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-(--text-secondary)">Người phê duyệt & thời điểm</dt>
                <dd className="mt-0.5 font-mono text-(--text-primary)">
                  {view.policy.reviewed_by ? (
                    <details>
                      <summary className="cursor-pointer">
                        Chi tiết kỹ thuật người phê duyệt
                      </summary>
                      <code className="break-all">{view.policy.reviewed_by}</code>
                    </details>
                  ) : (
                    '—'
                  )}
                  {view.policy.reviewed_at ? ` · ${formatTimestamp(view.policy.reviewed_at)}` : ''}
                </dd>
              </div>
            </dl>
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}

export function EffectiveClaimPolicyPanel() {
  return (
    <SessionScreen
      title="Tra cứu chính sách khiếu nại hiệu lực"
      headerIcon={CalendarCheck}
      discloseReference
      intro="Xác định chính xác một phiên bản chính sách khiếu nại đã duyệt theo hãng vận chuyển, loại khiếu nại và ngày nghiệp vụ Việt Nam."
      navigation={<RatesTabs current="effective-claims" />}
    >
      {(token, onSessionInvalid) => (
        <EffectiveClaimPolicyContent token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
