'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import type { ClaimPolicy } from '@shipde/contracts';
import {
  CARRIER_LABEL,
  CATEGORY_LABEL,
  EVIDENCE_LABEL,
  NO_REVIEWER,
  STATUS_BADGE,
  TRIGGER_LABEL,
  formatDate,
  formatTimestamp,
} from './labels';

/** One stored version. Source, author, reviewer, status and effective range are always visible. */
export function ClaimPolicyRow({ policy }: { policy: ClaimPolicy }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const status = STATUS_BADGE[policy.status];
  const versionName = `${CARRIER_LABEL[policy.carrier_code]} ${CATEGORY_LABEL[policy.claim_category]} v${policy.version}`;
  const reviewLabel =
    policy.status === 'DRAFT' || policy.status === 'PENDING_REVIEW'
      ? 'Mở xét duyệt'
      : 'Xem kết quả duyệt';
  const range = `${formatDate(policy.effective_from)} – ${
    policy.effective_to ? formatDate(policy.effective_to) : 'không thời hạn'
  }`;
  return (
    <>
      <tr data-testid={`policy-row-${policy.id}`}>
        <td>{CARRIER_LABEL[policy.carrier_code]}</td>
        <td>{CATEGORY_LABEL[policy.claim_category]}</td>
        <td>
          <span className="block tabular-nums">v{policy.version}</span>
          <Link
            className="inline-flex min-h-8 items-center whitespace-nowrap text-sm font-medium text-(--text-primary) underline underline-offset-2"
            href={`/reconciliation/rates/claims/${encodeURIComponent(policy.id)}/review`}
          >
            {reviewLabel}
            <span className="sr-only">{` ${versionName}`}</span>
          </Link>
        </td>
        <td>
          <span className={status.className}>{status.label}</span>
        </td>
        <td className="tabular-nums">
          {policy.deadline_days} ngày sau khi {TRIGGER_LABEL[policy.trigger_event]}
        </td>
        <td className="tabular-nums">{range}</td>
        <td>
          <button
            type="button"
            className="btn-secondary"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? 'Ẩn chi tiết' : 'Xem chi tiết'}
            <span className="sr-only">{` ${versionName}`}</span>
          </button>
        </td>
      </tr>
      <tr id={detailId} hidden={!open} data-testid={`policy-detail-${policy.id}`}>
        <td colSpan={7} className="bg-(--bg-subtle)">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="font-semibold">Nguồn hợp đồng / điều khoản</dt>
              <dd className="break-words whitespace-pre-wrap">{policy.source_reference}</dd>
            </div>
            <div>
              <dt className="font-semibold">Bằng chứng bắt buộc</dt>
              <dd>
                <ul className="list-disc pl-5">
                  {policy.evidence_requirements.map((code) => (
                    <li key={code}>{EVIDENCE_LABEL[code]}</li>
                  ))}
                </ul>
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Người soạn</dt>
              <dd>
                <code className="font-mono break-all">{policy.created_by}</code>
                <span className="block text-(--text-secondary)">
                  {formatTimestamp(policy.created_at)}
                </span>
              </dd>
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
