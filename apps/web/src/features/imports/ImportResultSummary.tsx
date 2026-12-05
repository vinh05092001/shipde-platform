'use client';

import React from 'react';
import type { ImportTemplateType } from '@shipde/contracts';
import { IMPORT_STATUS_META, IMPORT_TEMPLATE_LABEL, type ImportResult } from './import-state';

function outcomeNote(result: ImportResult, templateType: ImportTemplateType): string {
  const label = IMPORT_TEMPLATE_LABEL[templateType];
  switch (result.status) {
    case 'UPLOADED':
    case 'VALIDATING':
      return 'Hệ thống đang kiểm tra từng dòng; bấm "Chi tiết" ở lịch sử nhập bên dưới để theo dõi và làm mới kết quả.';
    case 'BLOCKED':
      return `Có ${result.error_rows} dòng lỗi chặn áp dụng. Sửa tệp rồi tải lên lại; chưa có ${label} nào thay đổi.`;
    case 'STAGED':
      if (templateType === 'warehouses')
        return 'Tệp đã kiểm tra xong. Bấm "Chi tiết" ở lịch sử nhập bên dưới để xem từng dòng.';
      return 'Tệp hợp lệ và sẵn sàng áp dụng. Bấm "Chi tiết" ở lịch sử nhập bên dưới để kiểm tra từng dòng và xác nhận áp dụng; chưa có chi nhánh nào thay đổi.';
    case 'FAILED':
      // The server replays the same import for identical bytes, so resending cannot help.
      return `Xử lý tệp thất bại; chưa có ${label} nào thay đổi. Sửa nội dung tệp (ví dụ thêm dòng dữ liệu ${label}) rồi tải lên tệp đã sửa: tải lại cùng một tệp sẽ chỉ hiện lại kết quả này.`;
    default:
      return 'Lượt nhập này không còn ở trạng thái chờ áp dụng.';
  }
}

/** The four validation counts of an import (the upload answer and the detail, Slice B1c). */
export function ImportCounts({ result, testId }: { result: ImportResult; testId?: string }) {
  const counts: Array<[string, number]> = [
    ['Tổng số dòng', result.total_rows],
    ['Hợp lệ', result.valid_rows],
    ['Lỗi chặn', result.error_rows],
    ['Cảnh báo', result.warning_rows],
  ];
  return (
    <dl data-testid={testId} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {counts.map(([label, value]) => (
        <div key={label} className="border-l border-[var(--border-subtle)] pl-3">
          <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
          <dd className="text-base font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ImportResultSummary({
  result,
  duplicate,
  templateType = 'branches',
}: {
  result: ImportResult;
  duplicate: boolean;
  templateType?: ImportTemplateType;
}) {
  const meta = IMPORT_STATUS_META[result.status];
  return (
    <section
      aria-labelledby="import-result-heading"
      data-testid="import-result"
      className="space-y-3 border-t border-[var(--border-subtle)] pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="import-result-heading" className="text-sm font-semibold">
          Kết quả kiểm tra: <span className="font-mono">{result.file_name}</span> (phiên bản{' '}
          <span className="tabular-nums">{result.revision}</span>)
        </h3>
        <span data-testid="import-result-status" className={meta.badge}>
          {meta.label}
        </span>
      </div>
      <p role="status" data-testid="upload-status" className="text-sm text-[var(--text-secondary)]">
        {duplicate
          ? 'Tệp này đã được tải lên trước đó; đang hiển thị kết quả của lượt nhập hiện có.'
          : `Đã tiếp nhận tệp CSV ${IMPORT_TEMPLATE_LABEL[templateType]}.`}
      </p>
      <ImportCounts result={result} />
      <p data-testid="import-result-note" className="text-sm">
        {outcomeNote(result, templateType)}
      </p>
    </section>
  );
}
