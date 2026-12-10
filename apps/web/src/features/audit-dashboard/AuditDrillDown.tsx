'use client';

import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { AuditDashboardFindingDetail } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { AuditEvidenceCard, AuditFee, findingTone, maskedReference } from './AuditEvidenceCard';
import { FINDING_STATUSES, RULE_CODES } from '@/features/audit-findings/findings-api';
import { formatVnd, STATUS_BADGE } from '@/features/audit-findings/labels';
import { STATUS_LABEL as CLAIM_STATUS } from '@/features/claim-tracking/tracking-view';
import { CARRIER_LABEL } from '@/features/cod-ledger/labels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import { CASE_STATE_LABEL, FINDING_TYPE_LABEL } from '@/features/finding-cases/case-labels';
import { formatTime } from '@/features/tracking/labels';
import {
  type DrillDownQuery,
  loadDrillDown,
  loadFindingDetail,
  MATCH_LABEL,
} from './drill-down-api';
import { MONEY_LABELS, type SummaryFilters } from './summary-api';

const money = (amount: number | null) => (amount === null ? 'Chưa có số liệu' : formatVnd(amount));

function FindingEvidence({ detail }: { detail: AuditDashboardFindingDetail }) {
  const { shipment, lineage, case: openedCase, claims } = detail;
  const row = lineage.statement_row;
  const levels = openedCase?.money_levels;
  return (
    <div className="space-y-4">
      <p className="text-sm text-(--text-secondary)">
        Vận đơn <strong className="break-all">{shipment.tracking_code}</strong> ·{' '}
        {CARRIER_LABEL[shipment.carrier_code]} · {SHIPMENT_STATUS_LABEL[shipment.current_status]}
      </p>
      <ul aria-label="Quy tắc và số liệu sai lệch">
        <AuditEvidenceCard finding={detail.finding} />
      </ul>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <h3 className="font-semibold">Nguồn bảng kê</h3>
          {row ? (
            <dl className="space-y-1 break-words text-sm">
              <div>
                <dt className="inline">Dòng bảng kê </dt>
                <dd className="inline font-semibold">
                  {row.line_number} · <AuditFee code={row.fee_type} />
                </dd>
              </div>
              <div>
                <dt className="inline">Mã bảng kê </dt>
                <dd className="inline text-(--text-muted)">{maskedReference(row.statement_id)}</dd>
              </div>
              <div>
                <dt className="inline">Kỳ đối soát </dt>
                <dd className="inline">
                  {row.statement_period_start} – {row.statement_period_end}
                </dd>
              </div>
              <div>
                <dt className="inline">Kết quả khớp </dt>
                <dd className="inline">{MATCH_LABEL[row.match_status]}</dd>
              </div>
              <div>
                <dt className="inline">Mã băm </dt>
                <dd className="inline text-(--text-muted)">
                  {maskedReference(row.statement_checksum)}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-(--text-secondary)">Chưa có dòng bảng kê liên kết.</p>
          )}
        </div>
        <div className="space-y-2">
          <h3 className="font-semibold">Hồ sơ xử lý</h3>
          {openedCase && levels ? (
            <>
              <p className="text-sm">
                {CASE_STATE_LABEL[openedCase.status]} · Mở lúc {formatTime(openedCase.opened_at)}
              </p>
              <p className="text-sm break-words">
                Mã người mở{' '}
                <span className="text-(--text-muted)">{maskedReference(openedCase.opened_by)}</span>
              </p>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                {(
                  [
                    [MONEY_LABELS.suspected, levels.suspected_vnd],
                    [MONEY_LABELS.verified, levels.verified_vnd],
                    [MONEY_LABELS.carrier_accepted, levels.accepted_vnd],
                    [MONEY_LABELS.bank_received, levels.received_vnd],
                  ] as const
                ).map(([label, amount]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd className="text-right font-semibold tabular-nums">{money(amount)}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className="text-sm text-(--text-secondary)">Chưa mở hồ sơ xử lý.</p>
          )}
        </div>
      </div>
      {claims.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold">Yêu cầu bồi hoàn</h3>
          <ul className="space-y-2 text-sm">
            {claims.map((claim) => (
              <li key={claim.claim_id} className="rounded-lg border border-(--border-subtle) p-3">
                <p>
                  {CLAIM_STATUS[claim.status]} · {formatTime(claim.created_at)}
                </p>
                <dl className="mt-2 grid gap-2 sm:grid-cols-3">
                  <div>
                    <dt>Yêu cầu</dt>
                    <dd className="text-right tabular-nums">{money(claim.requested_amount_vnd)}</dd>
                  </div>
                  <div>
                    <dt>Hãng chấp nhận</dt>
                    <dd className="text-right tabular-nums">{money(claim.accepted_amount_vnd)}</dd>
                  </div>
                  <div>
                    <dt>Đã thu hồi</dt>
                    <dd className="text-right tabular-nums">{money(claim.recovered_amount_vnd)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      )}
      {detail.sibling_finding_count > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold">Sai lệch khác trên vận đơn</h3>
          {detail.sibling_findings_truncated && (
            <p className="text-sm">
              Hiển thị {detail.sibling_findings.length} trong {detail.sibling_finding_count} sai
              lệch khác.
            </p>
          )}
          <ul className="space-y-2">
            {detail.sibling_findings.map((finding) => (
              <AuditEvidenceCard key={finding.finding_id} finding={finding} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function FindingDetail({
  id,
  token,
  onSessionInvalid,
  onClose,
}: {
  id: string;
  token: string;
  onSessionInvalid: SessionInvalid;
  onClose: () => void;
}) {
  const [query, setQuery] = useState({ id });
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    section.current?.scrollIntoView({ block: 'start' });
    heading.current?.focus({ preventScroll: true });
  }, []);
  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadFindingDetail,
    onSessionInvalid
  );
  return (
    <SectionCard>
      <section
        ref={section}
        aria-labelledby="audit-finding-detail"
        className="scroll-mt-20 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="audit-finding-detail" ref={heading} tabIndex={-1} className="font-semibold">
            Chi tiết sai lệch
          </h3>
          <button
            type="button"
            className="btn-secondary"
            onClick={onClose}
            aria-label="Đóng chi tiết"
            title="Đóng chi tiết"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
        {loading && <AuditLoading label="Đang tải chi tiết sai lệch…" />}
        {data && <FindingEvidence detail={data} />}
        {failure?.error.kind === 'forbidden' ? (
          <AuditListState
            forbidden
            description="Bạn chưa được cấp quyền xem chi tiết sai lệch."
            reference={failure.correlationId}
          />
        ) : failure ? (
          <AuditListState
            title="Chưa tải được chi tiết sai lệch"
            description="Hãy kiểm tra lại hoặc chọn sai lệch khác."
            reference={failure.correlationId}
            onRetry={() => setQuery({ id })}
          />
        ) : null}
      </section>
    </SectionCard>
  );
}

function AuditLoading({ label }: { label: string }) {
  return (
    <div role="status" className="space-y-2">
      <span className="sr-only">{label}</span>
      {[0, 1, 2].map((row) => (
        <div key={row} aria-hidden="true" className="h-10 animate-pulse rounded bg-(--bg-subtle)" />
      ))}
    </div>
  );
}

function AuditListState({
  forbidden = false,
  title,
  description,
  reference,
  onRetry,
}: {
  forbidden?: boolean;
  title?: string;
  description: string;
  reference: string | null;
  onRetry?: () => void;
}) {
  return (
    <div data-testid={forbidden ? 'state-forbidden' : 'state-error'}>
      <EmptyState
        variant="plain"
        kind={forbidden ? 'forbidden' : 'error'}
        title={forbidden ? 'Bạn không có quyền xem nội dung này (403)' : title}
        description={description}
        action={
          onRetry && (
            <button type="button" className="btn-secondary" onClick={onRetry}>
              Thử lại
            </button>
          )
        }
      />
      <CorrelationId disclosure value={reference} />
    </div>
  );
}

export function AuditDrillDown({
  token,
  filters,
  onSessionInvalid,
}: {
  token: string;
  filters: SummaryFilters;
  onSessionInvalid: SessionInvalid;
}) {
  const [query, setQuery] = useState<DrillDownQuery>({ ...filters, type: '', status: '', page: 1 });
  const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadDrillDown,
    onSessionInvalid
  );
  const update = (patch: Partial<DrillDownQuery>) => {
    setSelected(null);
    setQuery({ ...query, ...patch });
  };

  return (
    <section aria-labelledby="audit-findings-list" className="min-w-0 space-y-4">
      <SectionCard>
        <div className="space-y-4">
          <h2 id="audit-findings-list" className="console-card-title">
            Danh sách sai lệch
          </h2>
          {failure?.error.kind === 'forbidden' ? (
            <AuditListState
              forbidden
              description="Bạn chưa được cấp quyền xem danh sách sai lệch."
              reference={failure.correlationId}
            />
          ) : (
            <>
              <FilterBar
                label="Lọc danh sách sai lệch"
                idPrefix="audit-findings-filters"
                fields={[
                  {
                    id: 'type',
                    kind: 'select',
                    label: 'Loại sai lệch',
                    value: query.type,
                    allLabel: 'Tất cả loại',
                    options: RULE_CODES.map((value) => ({
                      value,
                      label: FINDING_TYPE_LABEL[value],
                    })),
                  },
                  {
                    id: 'status',
                    kind: 'select',
                    label: 'Trạng thái sai lệch',
                    value: query.status,
                    allLabel: 'Tất cả trạng thái',
                    options: FINDING_STATUSES.map((value) => ({
                      value,
                      label: STATUS_BADGE[value].label,
                    })),
                  },
                ]}
                onChange={(id, value) => {
                  if (id === 'type') update({ type: value as DrillDownQuery['type'], page: 1 });
                  else update({ status: value as DrillDownQuery['status'], page: 1 });
                }}
                onClear={() => update({ type: '', status: '', page: 1 })}
                showClear={false}
              />
              {loading && <AuditLoading label="Đang tải danh sách sai lệch…" />}
              {failure && (
                <AuditListState
                  title="Chưa tải được danh sách sai lệch"
                  description="Hãy thử tải lại danh sách."
                  reference={failure.correlationId}
                  onRetry={() => update({})}
                />
              )}
              {data && (
                <>
                  {data.items.length === 0 ? (
                    <EmptyState
                      variant="plain"
                      kind="filtered"
                      title="Không có sai lệch phù hợp."
                    />
                  ) : (
                    <ul className="grid gap-2 lg:grid-cols-2">
                      {data.items.map(({ finding, shipment, lineage }) => (
                        <li
                          key={finding.finding_id}
                          className="flex min-w-0 flex-wrap items-start justify-between gap-3 rounded-lg border border-(--border-subtle) p-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <p
                              className="line-clamp-2 break-words font-semibold"
                              title={finding.rule.title}
                            >
                              {finding.rule.title}
                            </p>
                            <p
                              className="truncate text-sm tabular-nums"
                              title={shipment.tracking_code}
                            >
                              {shipment.tracking_code}
                            </p>
                            <p className="text-xs text-(--text-secondary)">
                              {CARRIER_LABEL[shipment.carrier_code]} ·{' '}
                              {SHIPMENT_STATUS_LABEL[shipment.current_status]}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-(--text-secondary)">
                              <StatusBadge
                                label={STATUS_BADGE[finding.status].label}
                                tone={findingTone(finding.status)}
                                status={finding.status}
                              />
                              {lineage.statement_row && (
                                <span>Dòng bảng kê {lineage.statement_row.line_number}</span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn-secondary"
                            title="Chi tiết"
                            aria-label={`Chi tiết: ${finding.rule.title}, ${shipment.tracking_code}`}
                            onClick={(event) => {
                              opener.current = event.currentTarget;
                              setSelected(finding.finding_id);
                            }}
                          >
                            <Search aria-hidden="true" size={16} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                    <p role="status">
                      {data.total.toLocaleString('vi-VN')} sai lệch · Trang {data.page}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={query.page === 1}
                        onClick={() => update({ page: query.page - 1 })}
                      >
                        Trang trước
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!data.has_more}
                        onClick={() => update({ page: query.page + 1 })}
                      >
                        Trang sau
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </SectionCard>
      {failure?.error.kind !== 'forbidden' && selected && (
        <FindingDetail
          key={selected}
          id={selected}
          token={token}
          onSessionInvalid={onSessionInvalid}
          onClose={() => {
            setSelected(null);
            opener.current?.focus();
          }}
        />
      )}
    </section>
  );
}
