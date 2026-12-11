import React, { useId } from 'react';
import type { CarrierStatementImport } from '@shipde/contracts';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { issueFieldText } from './validation-labels';
import { StatementBatchTotals } from './StatementBatchTotals';
import { TechnicalDetails } from '@/components/notifications/StatePanels';
import { SEVERITY_TEXT, STATUS_TEXT, issueCodeText } from './labels';

/** The A1 answer as the SCR-IMPORT-01 card (D32): status, hash, counts, control totals, issues. */
export function StatementResult({
  data,
  duplicate,
  correlationId,
  embedded = false,
}: {
  data: CarrierStatementImport;
  duplicate: boolean;
  embedded?: boolean;
  correlationId: string | null;
}) {
  const headingId = useId();
  const issuesHeadingId = useId();
  const status = STATUS_TEXT[data.status];
  return (
    <section
      aria-labelledby={headingId}
      data-testid="statement-result"
      className={
        embedded ? 'space-y-4 border-t border-(--border-subtle) pt-4' : 'modern-card space-y-4 p-5'
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="text-base font-semibold">
          Bảng kê bản {data.revision}
        </h2>
        <StatusBadge
          testId="statement-status"
          tone={data.status === 'BLOCKED' ? 'risk' : 'ok'}
          label={status.label}
        />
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
      <StatementBatchTotals data={data} />
      {data.issues.length > 0 ? (
        <>
          <div className="hidden max-w-full overflow-x-auto md:block">
            <table data-testid="statement-issues-table" className="w-full border-collapse text-sm">
              <caption className="pb-2 text-left font-medium">Vấn đề theo dòng</caption>
              <thead className="bg-(--bg-subtle)">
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
                    <td className="py-2 pr-3">{issueFieldText(issue.field)}</td>
                    <td className="py-2 pr-3">{issueCodeText(issue.code)}</td>
                    <td className="py-2">
                      <StatusBadge
                        tone={issue.severity === 'BLOCKING' ? 'risk' : 'warn'}
                        label={SEVERITY_TEXT[issue.severity]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-2 md:hidden" data-testid="statement-issues-mobile">
            <h3 id={issuesHeadingId} className="text-sm font-medium">
              Vấn đề theo dòng
            </h3>
            <ul aria-labelledby={issuesHeadingId} className="divide-y divide-(--border-subtle)">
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
                      <dd className="min-w-0 break-words text-right">
                        {issueFieldText(issue.field)}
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
      <TechnicalDetails>
        <p>
          Mã bảng kê: <code className="break-all">{data.id}</code>
        </p>
        <p>
          Mã tài khoản hãng: <code className="break-all">{data.carrier_account_id}</code>
        </p>
        <p>
          SHA-256 của tệp:{' '}
          <code data-testid="statement-sha" className="break-all">
            {data.file_sha256}
          </code>
        </p>
        {correlationId && (
          <p>
            Mã tra cứu: <code className="break-all">{correlationId}</code>
          </p>
        )}
      </TechnicalDetails>
    </section>
  );
}
