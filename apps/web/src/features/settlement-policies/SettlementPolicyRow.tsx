'use client';

import React, { useId, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Send, X } from 'lucide-react';
import type { SettlementPolicy } from '@shipde/contracts';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { STATUS_BADGE, formatDate, formatTimestamp } from '@/features/claim-policies/labels';
import { actionsFor, reasonProblem, type ReviewAccess } from './review-rules';
import type { ReviewAction } from './settlement-policies-api';

const TONES: Record<SettlementPolicy['status'], StatusTone> = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warn',
  APPROVED: 'ok',
  REJECTED: 'risk',
};
const ICON_BUTTON = 'btn-secondary inline-flex size-11 items-center justify-center p-0 md:size-9';

function ScheduleCell({ label, value }: { label: string; value: string }) {
  return (
    <td
      role="cell"
      className="grid grid-cols-2 items-start gap-2 px-0 py-1 tabular-nums md:table-cell md:px-2 md:py-2"
    >
      <span aria-hidden="true" className="font-medium text-(--text-secondary) md:hidden">
        {label}
      </span>
      <span className="line-clamp-2 min-w-0 break-words" title={value}>
        {value}
      </span>
    </td>
  );
}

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
      <tr
        role="row"
        data-testid={`policy-row-${policy.id}`}
        className="grid min-w-0 gap-1 rounded-lg border border-(--border-subtle) p-3 md:table-row md:rounded-none md:border-x-0 md:border-t-0 md:p-0"
      >
        <ScheduleCell label="Phiên bản" value={`v${policy.version}`} />
        <td
          role="cell"
          className="grid grid-cols-2 items-start gap-2 px-0 py-1 md:table-cell md:px-2 md:py-2"
        >
          <span aria-hidden="true" className="font-medium text-(--text-secondary) md:hidden">
            Trạng thái
          </span>
          <div>
            <StatusBadge label={status.label} tone={TONES[policy.status]} status={policy.status} />
          </div>
        </td>
        <ScheduleCell
          label="Đủ điều kiện"
          value={`${policy.eligibility_days_after_delivery} ngày sau giao`}
        />
        <ScheduleCell
          label="Chốt phiên"
          value={`${policy.batch_weekdays.map((day) => WEEKDAY[day]).join(', ')} lúc ${policy.batch_cutoff_time}`}
        />
        <ScheduleCell
          label="Chuyển tiền"
          value={`${policy.transfer_lag_business_days} ngày làm việc`}
        />
        <ScheduleCell label="Hiệu lực" value={range} />
        <td role="cell" className="block px-0 py-1 md:table-cell md:px-2 md:py-2">
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              className={ICON_BUTTON}
              title={open ? 'Ẩn chi tiết' : 'Xem chi tiết'}
              aria-label={`${open ? 'Ẩn chi tiết' : 'Xem chi tiết'}${label}`}
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? (
                <ChevronUp aria-hidden="true" size={16} />
              ) : (
                <ChevronDown aria-hidden="true" size={16} />
              )}
            </button>
            {actions.submit && (
              <button
                type="button"
                className={ICON_BUTTON}
                title="Gửi duyệt"
                aria-label={`Gửi duyệt${label}`}
                disabled={busy}
                onClick={() => void onReview(policy.id, 'submit', null)}
              >
                <Send aria-hidden="true" size={16} />
              </button>
            )}
            {actions.review && (
              <>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title="Duyệt"
                  aria-label={`Duyệt${label}`}
                  disabled={busy}
                  onClick={() => void onReview(policy.id, 'approve', null)}
                >
                  <Check aria-hidden="true" size={16} />
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title="Từ chối"
                  aria-label={`Từ chối${label}`}
                  disabled={busy}
                  aria-expanded={rejecting}
                  onClick={() => setRejecting((value) => !value)}
                >
                  <X aria-hidden="true" size={16} />
                </button>
              </>
            )}
          </div>
        </td>
      </tr>
      {(rejecting && actions.review) || actions.selfNote ? (
        <tr role="row" className="block md:table-row" data-testid={`policy-actions-${policy.id}`}>
          <td role="cell" colSpan={7} className="block md:table-cell">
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
                <button type="submit" className="btn-secondary" disabled={busy}>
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
      <tr
        id={detailId}
        role="row"
        hidden={!open}
        className={open ? 'block md:table-row' : 'hidden'}
        data-testid={`policy-detail-${policy.id}`}
      >
        <td role="cell" colSpan={7} className="block bg-(--bg-subtle) md:table-cell">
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
      <span className="text-(--text-muted)">Người dùng · …{id.slice(-6)}</span>
      {at && <span className="block text-(--text-secondary)">{formatTimestamp(at)}</span>}
    </dd>
  );
}
