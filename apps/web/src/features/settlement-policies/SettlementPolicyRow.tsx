'use client';

import React, { useId, useState } from 'react';
import type { SettlementPolicy } from '@shipde/contracts';
import { STATUS_BADGE, formatDate, formatTimestamp } from '@/features/claim-policies/labels';
import { actionsFor, reasonProblem, type ReviewAccess } from './review-rules';
import type { ReviewAction } from './settlement-policies-api';

const WEEKDAY = ['', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const NO_REVIEWER: Record<SettlementPolicy['status'], string> = {
  DRAFT: 'Chưa có. Bản nháp không dùng để dự tính mốc đối soát.',
  PENDING_REVIEW: 'Chưa có. Bản chờ duyệt chưa dùng để dự tính mốc đối soát.',
  APPROVED: 'Chưa có.',
  REJECTED: 'Chưa có.',
};

/** One stored version: values, source, author, reviewer, status, range and its review actions. */
export function SettlementPolicyRow({
  policy,
  access,
  userId,
  busy,
  onReview,
}: {
  policy: SettlementPolicy;
  access: ReviewAccess;
  userId: string | null;
  busy: boolean;
  onReview: (id: string, action: ReviewAction, reason: string | null) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const detailId = useId();
  const reasonId = useId();
  const status = STATUS_BADGE[policy.status];
  const actions = actionsFor(policy, access, userId);
  const label = ` v${policy.version}`;
  const range = `${formatDate(policy.effective_from)} – ${
    policy.effective_to ? formatDate(policy.effective_to) : 'không thời hạn'
  }`;

  const reject = async (event: React.FormEvent) => {
    event.preventDefault();
    const found = reasonProblem(reason);
    setProblem(found);
    if (found) return;
    if (await onReview(policy.id, 'reject', reason)) {
      setRejecting(false);
      setReason('');
    }
  };

  return (
    <>
      <tr data-testid={`policy-row-${policy.id}`}>
        <td className="tabular-nums">v{policy.version}</td>
        <td>
          <span className={status.className}>{status.label}</span>
        </td>
        <td className="tabular-nums">{policy.eligibility_days_after_delivery} ngày sau giao</td>
        <td className="tabular-nums">
          {policy.batch_weekdays.map((day) => WEEKDAY[day]).join(', ')} lúc{' '}
          {policy.batch_cutoff_time}
        </td>
        <td className="tabular-nums">{policy.transfer_lag_business_days} ngày làm việc</td>
        <td className="tabular-nums">{range}</td>
        <td className="space-x-2 whitespace-nowrap">
          <button
            type="button"
            className="btn-secondary"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? 'Ẩn chi tiết' : 'Xem chi tiết'}
            <span className="sr-only">{label}</span>
          </button>
          {actions.submit && (
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void onReview(policy.id, 'submit', null)}
            >
              Gửi duyệt<span className="sr-only">{label}</span>
            </button>
          )}
          {actions.review && (
            <>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => void onReview(policy.id, 'approve', null)}
              >
                Duyệt<span className="sr-only">{label}</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                aria-expanded={rejecting}
                onClick={() => setRejecting((value) => !value)}
              >
                Từ chối<span className="sr-only">{label}</span>
              </button>
            </>
          )}
        </td>
      </tr>
      {(rejecting && actions.review) || actions.selfNote ? (
        <tr data-testid={`policy-actions-${policy.id}`}>
          <td colSpan={7}>
            {actions.selfNote && (
              <p className="text-sm text-(--text-secondary)">{actions.selfNote}</p>
            )}
            {rejecting && actions.review && (
              <form className="flex flex-wrap items-end gap-2" onSubmit={reject} noValidate>
                <div className="flex flex-col gap-1">
                  <label htmlFor={reasonId} className="text-sm font-semibold">
                    Lý do từ chối{label}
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
                  Xác nhận từ chối
                </button>
                {problem && (
                  <p id={`${reasonId}-problem`} role="alert" className="w-full text-sm">
                    {problem}
                  </p>
                )}
              </form>
            )}
          </td>
        </tr>
      ) : null}
      <tr id={detailId} hidden={!open} data-testid={`policy-detail-${policy.id}`}>
        <td colSpan={7} className="bg-(--bg-subtle)">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="font-semibold">Nguồn hợp đồng / điều khoản</dt>
              <dd className="break-words whitespace-pre-wrap">{policy.source_reference}</dd>
            </div>
            <div>
              <dt className="font-semibold">Ngày nghỉ không chốt phiên</dt>
              <dd className="tabular-nums">
                {policy.holidays.length ? policy.holidays.map(formatDate).join(', ') : 'Không có'}
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Người soạn</dt>
              <Actor id={policy.created_by} at={policy.created_at} />
              {policy.submitted_by && (
                <>
                  <dt className="mt-2 font-semibold">Người gửi duyệt</dt>
                  <Actor id={policy.submitted_by} at={policy.submitted_at} />
                </>
              )}
              <dt className="mt-2 font-semibold">Người duyệt</dt>
              {policy.reviewed_by ? (
                <Actor id={policy.reviewed_by} at={policy.reviewed_at} />
              ) : (
                <dd className="text-(--text-secondary)">{NO_REVIEWER[policy.status]}</dd>
              )}
            </div>
            {policy.review_note !== null && (
              <div className="sm:col-span-2">
                <dt className="font-semibold">Lý do từ chối</dt>
                <dd className="break-words whitespace-pre-wrap">{policy.review_note}</dd>
              </div>
            )}
          </dl>
        </td>
      </tr>
    </>
  );
}

function Actor({ id, at }: { id: string; at: string | null }) {
  return (
    <dd>
      <code className="font-mono break-all">{id}</code>
      {at && <span className="block text-(--text-secondary)">{formatTimestamp(at)}</span>}
    </dd>
  );
}
