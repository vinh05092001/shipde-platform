'use client';

import React, { useId, useState } from 'react';
import type { RateVersion } from '@shipde/contracts';
import { CalendarDays, Check, Map, Send, X } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { STATUS_BADGE, formatDate, formatTimestamp } from '@/features/claim-policies/labels';
import { reasonProblem, type ReviewAccess } from '@/features/settlement-policies/review-rules';
import type { ReviewAction } from './rate-versions-api';
import { versionActions } from './review-outcome';

const NO_REVIEWER: Record<RateVersion['status'], string> = {
  DRAFT: 'Chưa có. Bản nháp không dùng để kết luận cước hãng thu sai.',
  PENDING_REVIEW: 'Chưa có. Bản chờ duyệt chưa dùng để kết luận cước hãng thu sai.',
  APPROVED: 'Chưa có.',
  REJECTED: 'Chưa có.',
};

const POLICY_TONE: Record<RateVersion['status'], StatusTone> = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warn',
  APPROVED: 'ok',
  REJECTED: 'risk',
};

/** One stored rate version: header, source, review trail and its review actions (D10-D11). */
export function RateVersionDetail({
  version,
  access,
  userId,
  busy,
  onReview,
}: {
  version: RateVersion;
  access: ReviewAccess;
  userId: string | null;
  busy: boolean;
  onReview: (action: ReviewAction, reason: string | null) => Promise<boolean>;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const reasonId = useId();
  const status = STATUS_BADGE[version.status];
  const actions = versionActions(version, access, userId);
  const range = `${formatDate(version.effective_from)} – ${
    version.effective_to ? formatDate(version.effective_to) : 'không thời hạn'
  }`;

  const reject = async (event: React.FormEvent) => {
    event.preventDefault();
    const found = reasonProblem(reason);
    setProblem(found);
    if (found) return;
    if (await onReview('reject', reason)) {
      setRejecting(false);
      setReason('');
    }
  };

  return (
    <SectionCard testId={`rate-version-${version.id}`} flush>
      <div className="min-w-0 space-y-4 p-4 sm:p-6">
        <header className="flex flex-wrap items-center gap-3">
          <h2 className="min-w-0 text-lg font-semibold">
            <code className="font-mono text-(--text-secondary)">{version.service_code}</code> ·
            phiên bản {version.version}
          </h2>
          <StatusBadge tone={POLICY_TONE[version.status]} label={status.label} />
        </header>
        <div className="grid gap-3 sm:grid-cols-2">
          <StatCard
            label="Số vùng giá"
            value={version.zones.length}
            tone={version.zones.length ? 'info' : 'neutral'}
            icon={Map}
          />
          <div className="min-w-0">
            <p className="console-label flex items-center gap-2 text-(--text-secondary)">
              <CalendarDays size={16} aria-hidden="true" /> Hiệu lực
            </p>
            <p className="mt-2 tabular-nums">{range}</p>
          </div>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-semibold">Tài khoản hãng</dt>
            <dd>
              <details className="text-meta text-(--text-secondary)">
                <summary className="cursor-pointer">Chi tiết kỹ thuật tài khoản hãng</summary>
                <code className="font-mono break-all">{version.carrier_account_id}</code>
              </details>
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="font-semibold">Nguồn hợp đồng / điều khoản</dt>
            <dd className="break-words whitespace-pre-wrap">{version.source_reference}</dd>
          </div>
          <div>
            <dt className="font-semibold">Người soạn</dt>
            <Actor id={version.created_by} at={version.created_at} />
            {version.submitted_by && (
              <>
                <dt className="mt-2 font-semibold">Người gửi duyệt</dt>
                <Actor id={version.submitted_by} at={version.submitted_at} />
              </>
            )}
            <dt className="mt-2 font-semibold">Người duyệt</dt>
            {version.reviewed_by ? (
              <Actor id={version.reviewed_by} at={version.reviewed_at} />
            ) : (
              <dd className="text-(--text-secondary)">{NO_REVIEWER[version.status]}</dd>
            )}
          </div>
          {version.review_note !== null && (
            <div className="sm:col-span-2">
              <dt className="font-semibold">Lý do từ chối</dt>
              <dd className="break-words whitespace-pre-wrap">{version.review_note}</dd>
            </div>
          )}
        </dl>
        <div className="flex flex-wrap gap-2" data-testid="rate-version-actions">
          {actions.submit && (
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void onReview('submit', null)}
            >
              <Send size={16} aria-hidden="true" />
              Gửi duyệt
            </button>
          )}
          {actions.review && (
            <>
              <button
                type="button"
                className={rejecting ? 'btn-secondary' : 'btn-primary'}
                disabled={busy}
                onClick={() => void onReview('approve', null)}
              >
                <Check size={16} aria-hidden="true" />
                Duyệt
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                aria-expanded={rejecting}
                onClick={() => setRejecting((value) => !value)}
              >
                <X size={16} aria-hidden="true" />
                Từ chối
              </button>
            </>
          )}
        </div>
        {actions.selfNote && (
          <p data-testid="self-review-note" className="text-sm text-(--text-secondary)">
            {actions.selfNote}
          </p>
        )}
        {rejecting && actions.review && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={reject} noValidate>
            <div className="flex flex-col gap-1">
              <label htmlFor={reasonId} className="text-sm font-semibold">
                Lý do từ chối
              </label>
              <input
                id={reasonId}
                className="modern-input"
                value={reason}
                aria-invalid={problem !== null}
                aria-describedby={problem ? `${reasonId}-problem` : undefined}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <button type="submit" className="btn-primary" disabled={busy}>
              <X size={16} aria-hidden="true" />
              Xác nhận từ chối
            </button>
            {problem && (
              <p id={`${reasonId}-problem`} role="alert" className="w-full text-sm">
                {problem}
              </p>
            )}
          </form>
        )}
      </div>
    </SectionCard>
  );
}

function Actor({ id, at }: { id: string; at: string | null }) {
  return (
    <dd>
      <details className="text-meta text-(--text-secondary)">
        <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
        <code className="font-mono break-all">{id}</code>
      </details>
      {at && <span className="block text-(--text-secondary)">{formatTimestamp(at)}</span>}
    </dd>
  );
}
