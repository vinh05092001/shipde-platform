import React, { useId } from 'react';
import { issueCodeText, SEVERITY_TEXT } from './labels';
import { issueFieldText } from './validation-labels';
import type { ValidationIssuesViewProps } from './ValidationIssuesSection';
import {
  isValidationCode,
  isValidationField,
  isValidationSeverity,
  VALIDATION_ISSUE_CODES,
  VALIDATION_ISSUE_FIELDS,
  VALIDATION_ISSUE_SEVERITIES,
} from './validation-issues-decode';

export function ValidationIssueFilters({
  filter,
  locked,
  onSeverityChange,
  onFieldChange,
  onCodeChange,
}: Pick<
  ValidationIssuesViewProps,
  'filter' | 'onSeverityChange' | 'onFieldChange' | 'onCodeChange'
> & { locked: boolean }) {
  const severityId = useId();
  const fieldId = useId();
  const codeId = useId();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="space-y-1">
        <label htmlFor={severityId} className="block text-xs font-medium text-(--text-secondary)">
          Lọc theo mức độ
        </label>
        <select
          id={severityId}
          data-testid="validation-issues-filter-severity"
          disabled={locked}
          value={filter.severity ?? ''}
          onChange={(event) => {
            const value = event.target.value;
            onSeverityChange(isValidationSeverity(value) ? value : null);
          }}
          className="modern-input min-h-10 w-full rounded-lg px-3 py-2 text-sm"
        >
          <option value="">Tất cả mức độ</option>
          {VALIDATION_ISSUE_SEVERITIES.map((sev) => (
            <option key={sev} value={sev}>
              {SEVERITY_TEXT[sev]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <label htmlFor={fieldId} className="block text-xs font-medium text-(--text-secondary)">
          Lọc theo cột
        </label>
        <select
          id={fieldId}
          data-testid="validation-issues-filter-field"
          disabled={locked}
          value={filter.field ?? ''}
          onChange={(event) => {
            const value = event.target.value;
            onFieldChange(isValidationField(value) ? value : null);
          }}
          className="modern-input min-h-10 w-full rounded-lg px-3 py-2 text-sm"
        >
          <option value="">Tất cả cột</option>
          {VALIDATION_ISSUE_FIELDS.map((field) => (
            <option key={field} value={field}>
              {issueFieldText(field)}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <label htmlFor={codeId} className="block text-xs font-medium text-(--text-secondary)">
          Lọc theo vấn đề
        </label>
        <select
          id={codeId}
          data-testid="validation-issues-filter-code"
          disabled={locked}
          value={filter.code ?? ''}
          onChange={(event) => {
            const value = event.target.value;
            onCodeChange(isValidationCode(value) ? value : null);
          }}
          className="modern-input min-h-10 w-full rounded-lg px-3 py-2 text-sm"
        >
          <option value="">Tất cả vấn đề</option>
          {VALIDATION_ISSUE_CODES.map((code) => (
            <option key={code} value={code}>
              {issueCodeText(code)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
