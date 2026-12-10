'use client';

import React, { useId, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { StatusBadge } from '@/components/ui/StatusBadge';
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

/** The column headers remain accessible when each version reflows into labeled fields. */
function MobileLabel({ children }: { children: string }) {
  return (
    <span aria-hidden="true" className="block text-xs text-(--text-secondary) lg:hidden">
      {children}
    </span>
  );
}

const POLICY_TONE = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warn',
  APPROVED: 'ok',
  REJECTED: 'risk',
} as const;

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
      <tr
        data-testid={`policy-row-${policy.id}`}
        className="max-lg:grid max-lg:grid-cols-2 max-lg:gap-x-4 max-lg:gap-y-3 max-lg:border-b max-lg:border-(--border-subtle) max-lg:p-4 max-lg:[&>td]:border-0! max-lg:[&>td]:p-0"
      >
        <td>
          <MobileLabel>Hãng</MobileLabel>
          <span className="block min-w-0 clamp-2" title={CARRIER_LABEL[policy.carrier_code]}>
            {CARRIER_LABEL[policy.carrier_code]}
          </span>
        </td>
        <td>
          <MobileLabel>Loại khiếu nại</MobileLabel>
          <span className="block min-w-0 clamp-2" title={CATEGORY_LABEL[policy.claim_category]}>
            {CATEGORY_LABEL[policy.claim_category]}
          </span>
        </td>
        <td>
          <MobileLabel>Phiên bản</MobileLabel>
          <span className="tabular-nums max-lg:mr-2 lg:block">v{policy.version}</span>
          <Link
            className="inline-flex min-h-10 items-center text-sm font-medium text-(--text-primary) underline underline-offset-2 lg:min-h-8 lg:whitespace-nowrap"
            href={`/reconciliation/rates/claims/${encodeURIComponent(policy.id)}/review`}
          >
            <ArrowUpRight aria-hidden="true" size={16} />
            <span className="sr-only">{reviewLabel}</span>
            <span className="sr-only">{` ${versionName}`}</span>
          </Link>
        </td>
        <td>
          <MobileLabel>Trạng thái</MobileLabel>
          <StatusBadge tone={POLICY_TONE[policy.status]} label={status.label} />
        </td>
        <td className="col-span-2 tabular-nums">
          <MobileLabel>Hạn khiếu nại</MobileLabel>
          <span
            className="block min-w-0 clamp-2"
            title={`${policy.deadline_days} ngày sau khi ${TRIGGER_LABEL[policy.trigger_event]}`}
          >
            {policy.deadline_days} ngày sau khi {TRIGGER_LABEL[policy.trigger_event]}
          </span>
        </td>
        <td className="col-span-2 tabular-nums">
          <MobileLabel>Hiệu lực</MobileLabel>
          <span className="block min-w-0 clamp-2" title={range}>
            {range}
          </span>
        </td>
        <td className="col-span-2">
          <button
            type="button"
            className="btn-secondary"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((value) => !value)}
          >
            <ChevronDown aria-hidden="true" size={16} className={open ? 'rotate-180' : ''} />
            <span className="sr-only">{open ? 'Ẩn chi tiết' : 'Xem chi tiết'}</span>
            <span className="sr-only">{` ${versionName}`}</span>
          </button>
        </td>
      </tr>
      <tr
        id={detailId}
        hidden={!open}
        className={open ? 'max-lg:block' : undefined}
        data-testid={`policy-detail-${policy.id}`}
      >
        <td colSpan={7} className="bg-(--bg-subtle) max-lg:block">
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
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
                <details className="text-meta text-(--text-secondary)">
                  <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                  <code className="font-mono break-all">{policy.created_by}</code>
                </details>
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
      <details className="text-meta text-(--text-secondary)">
        <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
        <code className="font-mono break-all">{id}</code>
      </details>
      {at && <span className="block text-(--text-secondary)">{formatTimestamp(at)}</span>}
    </dd>
  );
}
