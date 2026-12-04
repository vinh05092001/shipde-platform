import {
  ExportJobStatus,
  type ExportGenerationMetadata,
  type ExportJobItem,
  type ExportResource,
  type ExportFormat,
  type ExportRowResult,
} from '@shipde/contracts';
import { resolveExportRuleVersion } from '@shipde/config';
import { sanitizeMetadataFilters } from './export-filters';

/** A job's stored filters without internal markers, masked unless the viewer holds pii:unmask. */
export function viewerJobFilters(
  storedFilters: unknown,
  viewerHasPiiUnmask: boolean
): Record<string, unknown> {
  const rawFilters = (storedFilters as Record<string, unknown>) || {};
  const { __unmasked_pii, __effective_scopes, __worker_lease, ...cleanFilters } = rawFilters;
  return viewerHasPiiUnmask ? cleanFilters : sanitizeMetadataFilters(cleanFilters, false);
}

export function formatExportJobItem(
  job: any,
  explicitMetadata?: ExportGenerationMetadata,
  viewerHasPiiUnmask = false
): ExportJobItem {
  const sanitizedCleanFilters = viewerJobFilters(job.filters, viewerHasPiiUnmask);

  let metadata = explicitMetadata;
  if (!metadata && job.generation_metadata) {
    const rawMeta = job.generation_metadata as unknown as Record<string, unknown>;
    const { effective_scopes: _eff, ...cleanMeta } = rawMeta;
    metadata = cleanMeta as unknown as ExportGenerationMetadata;
    if (metadata.filters) {
      const {
        __unmasked_pii: _u,
        __effective_scopes: _e,
        __worker_lease: _w,
        ...cleanMetaFilters
      } = metadata.filters as Record<string, unknown>;
      metadata = {
        ...metadata,
        filters: viewerHasPiiUnmask
          ? cleanMetaFilters
          : sanitizeMetadataFilters(cleanMetaFilters, false),
      };
    }
  } else if (!metadata && job.status === ExportJobStatus.COMPLETED) {
    metadata = {
      export_id: job.id,
      generated_at: job.completed_at
        ? new Date(job.completed_at).toISOString()
        : new Date(job.created_at).toISOString(),
      merchant_id: job.merchant_id,
      requested_by: job.user_id,
      user_role: job.user?.role || 'MEMBER',
      resource: job.resource as ExportResource,
      format: job.format as ExportFormat,
      filters: sanitizedCleanFilters,
      rule_version: job.rule_version || resolveExportRuleVersion(),
      total_rows: job.total_rows || 0,
      succeeded_rows: job.succeeded_rows || 0,
      failed_rows: job.failed_rows || 0,
      checksum_sha256: job.checksum_sha256 || '',
    };
  }

  return {
    id: job.id,
    merchant_id: job.merchant_id,
    user_id: job.user_id,
    resource: job.resource as ExportResource,
    format: job.format as ExportFormat,
    status: job.status as ExportJobStatus,
    filters: Object.keys(sanitizedCleanFilters).length > 0 ? sanitizedCleanFilters : undefined,
    total_rows: job.total_rows || 0,
    processed_rows: job.processed_rows || 0,
    succeeded_rows: job.succeeded_rows || 0,
    failed_rows: job.failed_rows || 0,
    file_name: job.file_name || undefined,
    file_size_bytes: job.file_size_bytes || undefined,
    checksum_sha256: job.checksum_sha256 || undefined,
    error_code: job.error_code || undefined,
    error_message: job.error_message || undefined,
    download_url:
      job.status === ExportJobStatus.COMPLETED ? `/api/v1/exports/${job.id}/download` : undefined,
    metadata,
    row_results: (job.row_results as unknown as ExportRowResult[]) || undefined,
    rule_version: job.rule_version || undefined,
    created_at: job.created_at ? new Date(job.created_at).toISOString() : new Date().toISOString(),
    completed_at: job.completed_at ? new Date(job.completed_at).toISOString() : undefined,
  };
}
