'use client';

import React, { useId, useState } from 'react';
import type { ClaimPolicy } from '@shipde/contracts';
import {
  CARRIER_LABEL,
  CATEGORY_LABEL,
  EVIDENCE_LABEL,
  TRIGGER_LABEL,
  formatDate,
  formatTimestamp,
} from './labels';

/** One stored version. Source, author, reviewer, status and effective range are always visible. */
export function ClaimPolicyRow({ policy }: { policy: ClaimPolicy }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const range = `${formatDate(policy.effective_from)} – ${
    policy.effective_to ? formatDate(policy.effective_to) : 'không thời hạn'
  }`;
  return (
    <>
      <tr data-testid={`policy-row-${policy.id}`}>
        <td>{CARRIER_LABEL[policy.carrier_code]}</td>
        <td>{CATEGORY_LABEL[policy.claim_category]}</td>
        <td className="tabular-nums">v{policy.version}</td>
        <td>
          <span className="badge-warn">Bản nháp</span>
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
            <span className="sr-only">
              {` ${CARRIER_LABEL[policy.carrier_code]} ${CATEGORY_LABEL[policy.claim_category]} v${policy.version}`}
            </span>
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
              <dt className="mt-2 font-semibold">Người duyệt</dt>
              <dd className="text-(--text-secondary)">
                Chưa có. Bản nháp chưa được duyệt nên không dùng để tính hạn khiếu nại.
              </dd>
            </div>
          </dl>
        </td>
      </tr>
    </>
  );
}
