'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, Calculator, LockKeyhole } from 'lucide-react';
import type { RateVersion } from '@shipde/contracts';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { STATUS_BADGE } from '@/features/claim-policies/labels';
import type { LoadedSimulation, RateSimulationApiError } from './simulation-api';
import { ZONE_LABEL } from './simulation-form';
import { INCOMPLETE_TEXT, grams, stepRows, vatTerms } from './simulation-steps';

/** A version that is not APPROVED is labelled as such next to its result (D16). */
const NOT_APPROVED: Record<RateVersion['status'], string> = {
  DRAFT: 'Phiên bản này là bản nháp, chưa được duyệt. ',
  PENDING_REVIEW: 'Phiên bản này đang chờ duyệt. ',
  APPROVED: '',
  REJECTED: 'Phiên bản này đã bị từ chối. ',
};

/** Every D16 state of one run; the worked example only for a strictly decoded answer. */
export function SimulationResult({
  started,
  loading,
  loaded,
  error,
  retry,
}: {
  started: boolean;
  loading: boolean;
  loaded: LoadedSimulation | null;
  error: RateSimulationApiError | null;
  retry: () => void;
}) {
  if (!started)
    return (
      <SectionCard testId="state-not-run">
        <EmptyState
          icon={Calculator}
          title="Chưa tính ví dụ nào"
          description="Nhập mã một phiên bản biểu giá, vùng giá và cân nặng của một kiện hàng thử để xem cước được tính qua từng bước."
        />
      </SectionCard>
    );
  if (loading) return <LoadingPanel label="Đang tính ví dụ" />;
  if (error?.kind === 'forbidden')
    return (
      <div role="alert" data-testid="state-forbidden">
        <SectionCard>
          <EmptyState
            icon={LockKeyhole}
            title="Bạn không có quyền xem nội dung này (403)"
            description={error.message}
            action={
              <Link href="/" className="btn-secondary">
                Về bảng điều khiển
              </Link>
            }
          />
          <CorrelationId disclosure value={error.correlationId} />
        </SectionCard>
      </div>
    );
  if (error && error.kind !== 'unavailable') {
    const title = {
      replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác',
      missing: 'Không tìm thấy phiên bản biểu giá',
      validation: 'Ví dụ không hợp lệ',
      session: 'Phiên đăng nhập không còn hiệu lực',
    }[error.kind];
    return (
      <section
        role="alert"
        data-testid={`state-${error.kind}`}
        className="modern-card space-y-3 p-6"
      >
        <EmptyState
          icon={AlertTriangle}
          title={title}
          description={error.kind === 'replaced' ? 'Tải lại trang để tiếp tục.' : error.message}
        />
        <CorrelationId disclosure value={error.correlationId} />
      </section>
    );
  }
  if (error)
    return (
      <div role="alert" data-testid="state-error">
        <SectionCard>
          <EmptyState
            icon={AlertTriangle}
            title="Không tính được ví dụ"
            description={error.message}
            action={
              <button type="button" className="btn-secondary" onClick={retry}>
                Thử lại
              </button>
            }
          />
          <CorrelationId disclosure value={error.correlationId} />
        </SectionCard>
      </div>
    );
  return loaded ? <WorkedExample loaded={loaded} /> : null;
}

function WorkedExample({ loaded: { simulation, correlationId } }: { loaded: LoadedSimulation }) {
  const { rate_version: version, input, calculation } = simulation;
  const status = STATUS_BADGE[version.status];
  const priced = calculation.outcome === 'CALCULATED';
  const serviceLabel = version.service_code === 'GHN_STANDARD' ? 'Giao tiêu chuẩn GHN' : null;
  const tone = { APPROVED: 'ok', PENDING_REVIEW: 'warn', REJECTED: 'risk', DRAFT: 'neutral' }[
    version.status
  ] as 'ok' | 'warn' | 'risk' | 'neutral';
  return (
    <SectionCard
      testId="simulation-result"
      title={`Phiên bản ${version.version}`}
      actions={<StatusBadge status={version.status} label={status.label} tone={tone} icon="auto" />}
    >
      <div className="space-y-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-semibold">Dịch vụ</dt>
            <dd className={serviceLabel ? undefined : 'text-(--text-muted)'}>
              {serviceLabel ?? version.service_code}
            </dd>
          </div>
          <div>
            <dt className="font-semibold">Vùng giá</dt>
            <dd>{ZONE_LABEL[input.zone]}</dd>
          </div>
          <div>
            <dt className="font-semibold">Hệ số quy đổi · bước làm tròn</dt>
            <dd className="tabular-nums">
              {version.volumetric_divisor ?? 'không có'} · {grams(version.weight_rounding_step_g)}
            </dd>
          </div>
          <div>
            <dt className="font-semibold">VAT</dt>
            <dd>{vatTerms(version)}</dd>
          </div>
        </dl>
        {!priced && calculation.incomplete_reason && (
          <p role="status" data-testid="simulation-incomplete" className="text-sm font-semibold">
            Thiếu dữ liệu để tính cước: {INCOMPLETE_TEXT[calculation.incomplete_reason]} Không có số
            tiền nào được tính.
          </p>
        )}
        <table role="table" className="block w-full text-sm sm:table">
          <caption className="sr-only">Các bước tính cước</caption>
          <tbody role="rowgroup" className="grid gap-2 sm:table-row-group">
            {stepRows(simulation).map((row) => (
              <tr
                key={row.key}
                data-testid={`step-${row.key}`}
                role="row"
                className="grid gap-1 rounded-lg border border-(--border-subtle) p-3 sm:table-row sm:border-x-0 sm:border-t-0 sm:p-0"
              >
                <th
                  role="rowheader"
                  scope="row"
                  className="text-left font-semibold sm:py-2 sm:pr-4"
                >
                  <span className="line-clamp-2" title={row.label}>
                    {row.label}
                  </span>
                </th>
                <td role="cell" className="text-right tabular-nums sm:py-2">
                  <span className="line-clamp-2" title={row.value}>
                    {row.value}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-sm text-(--text-secondary)">
          {NOT_APPROVED[version.status]}Kết quả mô phỏng chỉ để kiểm tra biểu giá; nó không kết luận
          cước hãng thu sai.
        </p>
        <CorrelationId disclosure value={correlationId} />
      </div>
    </SectionCard>
  );
}
