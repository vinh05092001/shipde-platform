import React from 'react';
import type { CarrierStatementValidationIssueLine } from '@shipde/contracts';
import { issueCodeText } from './labels';
import { ISSUE_LINE_STATUS_TEXT, ISSUE_SEVERITY_BADGE, issueFieldText } from './validation-labels';

export function ValidationIssueTable({
  items,
  pageNumber,
}: {
  items: CarrierStatementValidationIssueLine[];
  pageNumber: number;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-(--border-subtle)">
      <table data-testid="validation-issues-table" className="w-full text-left text-sm">
        <caption className="sr-only">
          Danh sách dòng có vấn đề trong bảng kê, trang {pageNumber}
        </caption>
        <thead>
          <tr className="border-b border-(--border-subtle) bg-(--bg-subtle) text-xs text-(--text-secondary)">
            <th scope="col" className="px-3 py-2 font-semibold">
              Dòng
            </th>
            <th scope="col" className="px-3 py-2 font-semibold">
              Trạng thái dòng
            </th>
            <th scope="col" className="px-3 py-2 font-semibold">
              Vấn đề khớp bộ lọc
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-(--border-subtle)">
          {items.map((line) => {
            const statusBadge = ISSUE_LINE_STATUS_TEXT[line.status];
            return (
              <tr key={line.row_number} data-testid="validation-issue-line">
                <th
                  scope="row"
                  className="whitespace-nowrap px-3 py-2.5 align-top font-mono font-semibold tabular-nums"
                >
                  {line.row_number}
                </th>
                <td className="whitespace-nowrap px-3 py-2.5 align-top">
                  <span className={`inline-flex rounded px-2 py-0.5 ${statusBadge.badge}`}>
                    {statusBadge.label}
                  </span>
                </td>
                <td className="px-3 py-2.5 align-top">
                  <ul className="space-y-1.5">
                    {line.issues.map((issue) => {
                      const sevBadge = ISSUE_SEVERITY_BADGE[issue.severity];
                      return (
                        <li
                          key={`${issue.field}-${issue.code}`}
                          data-testid="validation-issue-entry"
                          className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
                        >
                          <span className={`inline-flex rounded px-1.5 py-0.5 ${sevBadge.badge}`}>
                            {sevBadge.label}
                          </span>
                          <span className="font-medium text-(--text-primary)">
                            {issueFieldText(issue.field)}
                          </span>
                          <span className="text-(--text-secondary)">—</span>
                          <span className="text-(--text-primary)">{issueCodeText(issue.code)}</span>
                        </li>
                      );
                    })}
                  </ul>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
