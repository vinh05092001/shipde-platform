import type { ImportDetailResponse, ImportSummary, UploadImportInput } from '@shipde/contracts';

// Compile the upload and preview consumer with the normal API typecheck.
type Preview<T extends { mapping: unknown[]; revisions: ImportSummary[] }> = T;
export type BranchPreview = Preview<ImportDetailResponse['data']>;
export const branchUpload = {
  template_type: 'branches',
  content: 'code,name,address_line,district,city\nBR-1,Branch,1 Road,D1,City',
  mime_type: 'text/csv',
} satisfies UploadImportInput;
