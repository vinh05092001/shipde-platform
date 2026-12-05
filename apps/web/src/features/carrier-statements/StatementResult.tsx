import React, { useId } from 'react';
import type { CarrierStatementImport } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { CONTROL_TEXT, SEVERITY_TEXT, STATUS_TEXT, issueCodeText, vnd } from './labels';

const declared = (amount: number | null) => (amount === null ? 'Không khai' : vnd(amount));

/** The A1 answer as the SCR-IMPORT-01 card (D32): status, hash, counts, control totals, issues. */
export function StatementResult({
  data,
  duplicate,
  correlationId,
}: {
  data: CarrierStatementImport;
  duplicate: boolean;
  correlationId: string | null;
}) {
  const headingId = useId();
  const status = STATUS_TEXT[data.status];
  return (
    <section
      aria-labelledby={headingId}
      data-testid="statement-result"
      className="modern-card space-y-4 p-5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="text-base font-semibold">
          Bảng kê bản {data.revision}
        </h2>
        <span data-testid="statement-status" className={status.badge}>
          {status.label}
        </span>
      </div>
      {duplicate && (
        <p role="status" data-testid="statement-duplicate" className="text-sm">
          {`Tệp này đã được nhập trước đó cho tài khoản này. Đây là bản đã lưu (bản ${data.revision}); không có bản mới nào được tạo.`}
        </p>
      )}
      <p className="text-sm text-(--text-secondary)">{status.detail}</p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <dt className="text-(--text-secondary)">Số dòng</dt>
        <dd data-testid="count-lines">{data.line_count}</dd>
        <dt className="text-(--text-secondary)">Dòng lỗi chặn</dt>
        <dd data-testid="count-errors">{data.error_line_count}</dd>
        <dt className="text-(--text-secondary)">Dòng cảnh báo</dt>
        <dd data-testid="count-warnings">{data.warning_line_count}</dd>
        <dt className="text-(--text-secondary)">Dung lượng</dt>
        <dd>{data.file_size_bytes} byte</dd>
        <dt className="text-(--text-secondary)">Mẫu / chuẩn hoá</dt>
        <dd>
          v{data.mapping_version} / v{data.normalization_version}
        </dd>
      </dl>
      <p className="text-xs text-(--text-secondary)">
        SHA-256 của tệp:{' '}
        <code data-testid="statement-sha" className="font-mono break-all">
          {data.file_sha256}
        </code>
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="text-left font-medium">Tổng kiểm soát theo lô</caption>
          <thead>
            <tr className="text-left text-(--text-secondary)">
              <th scope="col">Lô</th>
              <th scope="col">Số dòng</th>
              <th scope="col">COD cộng dòng</th>
              <th scope="col">COD hãng khai</th>
              <th scope="col">Phí cộng dòng</th>
              <th scope="col">Phí hãng khai</th>
              <th scope="col">Kiểm soát</th>
            </tr>
          </thead>
          <tbody>
            {data.batches.map((batch) => (
              <tr key={batch.batch_ref} data-testid="statement-batch">
                <th scope="row" className="font-mono font-normal">
                  {batch.batch_ref}
                </th>
                <td>{batch.line_count}</td>
                <td>{vnd(batch.cod_total_vnd)}</td>
                <td>{declared(batch.declared_cod_total_vnd)}</td>
                <td>{vnd(batch.fee_total_vnd)}</td>
                <td>{declared(batch.declared_fee_total_vnd)}</td>
                <td>
                  <span className={CONTROL_TEXT[batch.control_status].badge}>
                    {CONTROL_TEXT[batch.control_status].label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.issues.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="text-left font-medium">Vấn đề theo dòng</caption>
            <thead>
              <tr className="text-left text-(--text-secondary)">
                <th scope="col">Dòng</th>
                <th scope="col">Cột</th>
                <th scope="col">Vấn đề</th>
                <th scope="col">Mức</th>
              </tr>
            </thead>
            <tbody>
              {data.issues.map((issue, i) => (
                <tr
                  key={`${issue.row_number}-${issue.field}-${issue.code}-${i}`}
                  data-testid="statement-issue"
                >
                  <td>{issue.row_number}</td>
                  <td className="font-mono">{issue.field}</td>
                  <td>{issueCodeText(issue.code)}</td>
                  <td>{SEVERITY_TEXT[issue.severity]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm">Không có vấn đề nào ở các dòng.</p>
      )}
      {data.issues_truncated && (
        <p data-testid="statement-issues-truncated" className="text-sm">
          Chỉ hiện vấn đề của 100 dòng đầu có vấn đề; mọi vấn đề khác vẫn được lưu trên từng dòng.
        </p>
      )}
      <CorrelationId value={correlationId} />
    </section>
  );
}
