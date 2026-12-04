'use client';

import React from 'react';
import type { RateVersion } from '@shipde/contracts';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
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
      <section data-testid="state-not-run" className="modern-card space-y-2 p-6">
        <h2 className="font-semibold">Chưa tính ví dụ nào</h2>
        <p className="text-sm text-(--text-secondary)">
          Nhập mã một phiên bản biểu giá, vùng giá và cân nặng của một kiện hàng thử để xem cước
          được tính qua từng bước.
        </p>
      </section>
    );
  if (loading) return <LoadingPanel label="Đang tính ví dụ" />;
  if (error?.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={error.message}
        correlationId={error.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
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
        <h2 className="font-semibold">{title}</h2>
        <p className="text-sm text-(--text-secondary)">
          {error.kind === 'replaced' ? 'Tải lại trang để tiếp tục.' : error.message}
        </p>
        <CorrelationId value={error.correlationId} />
      </section>
    );
  }
  if (error) return <ErrorPanel title="Không tính được ví dụ" error={error} onRetry={retry} />;
  return loaded ? <WorkedExample loaded={loaded} /> : null;
}

function WorkedExample({ loaded: { simulation, correlationId } }: { loaded: LoadedSimulation }) {
  const { rate_version: version, input, calculation } = simulation;
  const status = STATUS_BADGE[version.status];
  const priced = calculation.outcome === 'CALCULATED';
  return (
    <section data-testid="simulation-result" className="modern-card space-y-4 p-6">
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
      <table className="w-full text-sm">
        <caption className="sr-only">Các bước tính cước</caption>
        <tbody>
          {stepRows(simulation).map((row) => (
            <tr
              key={row.key}
              data-testid={`step-${row.key}`}
              className="border-b border-(--border-subtle)"
            >
              <th scope="row" className="py-2 pr-4 text-left font-semibold">
                {row.label}
              </th>
              <td className="py-2 text-right tabular-nums">{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-(--text-secondary)">
        {NOT_APPROVED[version.status]}Kết quả mô phỏng chỉ để kiểm tra biểu giá; nó không kết luận
        cước hãng thu sai.
      </p>
      <CorrelationId value={correlationId} />
    </section>
  );
}
