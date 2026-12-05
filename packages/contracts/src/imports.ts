import type { components } from './openapi';

export type Meta = components['schemas']['Meta'];

// Request and response shapes are derived from the generated OpenAPI schemas.
export type UploadImportInput = components['schemas']['UploadImportInput'];

export interface ImportControlTotals {
  total_rows?: number;
  valid_rows?: number;
  error_rows?: number;
  warning_rows?: number;
  error_code?: string | null;
  error_message?: string | null;
}

export interface ImportColumnMapping {
  source_header?: string | null;
  field: string;
  header?: string | null;
  recognized?: boolean;
  required?: boolean;
  rule?: string;
  description?: string;
}

export type ImportRowIssue = components['schemas']['ImportRowIssue'];
export type ImportSummary = components['schemas']['ImportSummary'];
export type ImportRow = components['schemas']['ImportRowResult'] & {
  issues_json?: ImportRowIssue[];
};
export type ImportDetailResponse = components['schemas']['ImportDetailResponse'];
export type ListImportsResponse = components['schemas']['ListImportsResponse'];
export type ListImportRowsResponse = components['schemas']['ListImportRowsResponse'];
export type PromoteImportResponse = components['schemas']['PromoteImportResponse'];
