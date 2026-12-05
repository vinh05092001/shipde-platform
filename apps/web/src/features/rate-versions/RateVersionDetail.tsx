'use client';

import React, { useId, useState } from 'react';
import type { RateVersion } from '@shipde/contracts';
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
    <section data-testid={`rate-version-${version.id}`} className="modern-card space-y-4 p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">
          <code className="font-mono">{version.service_code}</code> · phiên bản {version.version}
        </h2>
        <span className={status.className}>{status.label}</span>
      </header>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-semibold">Tài khoản hãng</dt>
          <dd>
            <code className="font-mono break-all">{version.carrier_account_id}</code>
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Hiệu lực</dt>
          <dd className="tabular-nums">{range}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="font-semibold">Nguồn hợp đồng / điều khoản</dt>
          <dd className="break-words whitespace-pre-wrap">{version.source_reference}</dd>
        </div>
        <div>
          <dt className="font-semibold">Số vùng giá</dt>
          <dd className="tabular-nums">{version.zones.length}</dd>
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
            Gửi duyệt
          </button>
        )}
        {actions.review && (
          <>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void onReview('approve', null)}
            >
              Duyệt
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              aria-expanded={rejecting}
              onClick={() => setRejecting((value) => !value)}
            >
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
            Xác nhận từ chối
          </button>
          {problem && (
            <p id={`${reasonId}-problem`} role="alert" className="w-full text-sm">
              {problem}
            </p>
          )}
        </form>
      )}
    </section>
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
