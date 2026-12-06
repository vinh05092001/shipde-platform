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
  const batchesHeadingId = useId();
  const issuesHeadingId = useId();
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
      <div className="hidden max-w-full overflow-x-auto md:block">
        <table data-testid="statement-batches-table" className="w-full border-collapse text-sm">
          <caption className="pb-2 text-left font-medium">Tổng kiểm soát theo lô</caption>
          <thead>
            <tr className="border-b border-(--border-subtle) text-left text-(--text-secondary)">
              <th scope="col" className="py-2 pr-3 font-medium">
                Lô
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Số dòng
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                COD cộng dòng
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                COD hãng khai
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Phí cộng dòng
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Phí hãng khai
              </th>
              <th scope="col" className="py-2 font-medium">
                Kiểm soát
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-(--border-subtle)">
            {data.batches.map((batch) => (
              <tr key={batch.batch_ref} data-testid="statement-batch">
                <th scope="row" className="py-2 pr-3 text-left font-mono font-normal">
                  {batch.batch_ref}
                </th>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {batch.line_count}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {vnd(batch.cod_total_vnd)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {declared(batch.declared_cod_total_vnd)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {vnd(batch.fee_total_vnd)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {declared(batch.declared_fee_total_vnd)}
                </td>
                <td className="py-2 whitespace-nowrap">
                  <span className={CONTROL_TEXT[batch.control_status].badge}>
                    {CONTROL_TEXT[batch.control_status].label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-2 md:hidden" data-testid="statement-batches-mobile">
        <h3 id={batchesHeadingId} className="text-sm font-medium">
          Tổng kiểm soát theo lô
        </h3>
        <ul
          aria-labelledby={batchesHeadingId}
          className="divide-y divide-(--border-subtle) rounded-lg border border-(--border-subtle)"
        >
          {data.batches.map((batch) => (
            <li
              key={batch.batch_ref}
              data-testid="statement-batch-card"
              className="space-y-2.5 p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="sr-only">Lô: </span>
                  <span className="break-all font-mono font-semibold text-(--text-primary)">
                    {batch.batch_ref}
                  </span>
                  <span className="ml-2 text-xs tabular-nums text-(--text-secondary)">
                    <span className="sr-only">Số dòng: </span>
                    {batch.line_count} dòng
                  </span>
                </div>
                <span className={CONTROL_TEXT[batch.control_status].badge}>
                  <span className="sr-only">Kiểm soát: </span>
                  {CONTROL_TEXT[batch.control_status].label}
                </span>
              </div>
              <dl className="space-y-1.5 border-t border-(--border-subtle) pt-2 text-xs tabular-nums">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">COD cộng dòng</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {vnd(batch.cod_total_vnd)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">COD hãng khai</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {declared(batch.declared_cod_total_vnd)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">Phí cộng dòng</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {vnd(batch.fee_total_vnd)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">Phí hãng khai</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {declared(batch.declared_fee_total_vnd)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </div>
      {data.issues.length > 0 ? (
        <>
          <div className="hidden max-w-full overflow-x-auto md:block">
            <table data-testid="statement-issues-table" className="w-full border-collapse text-sm">
              <caption className="pb-2 text-left font-medium">Vấn đề theo dòng</caption>
              <thead>
                <tr className="border-b border-(--border-subtle) text-left text-(--text-secondary)">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Dòng
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Cột
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Vấn đề
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Mức
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-(--border-subtle)">
                {data.issues.map((issue, i) => (
                  <tr
                    key={`${issue.row_number}-${issue.field}-${issue.code}-${i}`}
                    data-testid="statement-issue"
                  >
                    <th
                      scope="row"
                      className="py-2 pr-3 text-left font-normal tabular-nums whitespace-nowrap"
                    >
                      {issue.row_number}
                    </th>
                    <td className="py-2 pr-3 font-mono whitespace-nowrap">{issue.field}</td>
                    <td className="py-2 pr-3">{issueCodeText(issue.code)}</td>
                    <td className="py-2 whitespace-nowrap">{SEVERITY_TEXT[issue.severity]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-2 md:hidden" data-testid="statement-issues-mobile">
            <h3 id={issuesHeadingId} className="text-sm font-medium">
              Vấn đề theo dòng
            </h3>
            <ul
              aria-labelledby={issuesHeadingId}
              className="divide-y divide-(--border-subtle) rounded-lg border border-(--border-subtle)"
            >
              {data.issues.map((issue, i) => (
                <li
                  key={`${issue.row_number}-${issue.field}-${issue.code}-${i}`}
                  data-testid="statement-issue-card"
                  className="space-y-1.5 p-3 text-sm"
                >
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-(--text-secondary)">Dòng</dt>
                      <dd className="font-mono font-semibold tabular-nums text-(--text-primary)">
                        {issue.row_number}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-(--text-secondary)">Cột</dt>
                      <dd className="break-all text-right font-mono text-(--text-primary)">
                        {issue.field}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-(--text-secondary)">Mức</dt>
                      <dd>
                        <span
                          className={issue.severity === 'BLOCKING' ? 'badge-risk' : 'badge-warn'}
                        >
                          {SEVERITY_TEXT[issue.severity]}
                        </span>
                      </dd>
                    </div>
                    <div className="space-y-0.5 border-t border-(--border-subtle) pt-1.5">
                      <dt className="text-(--text-secondary)">Vấn đề</dt>
                      <dd className="text-sm text-(--text-primary)">{issueCodeText(issue.code)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </div>
        </>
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
