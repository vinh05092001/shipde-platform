import { HttpStatus } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  ExportJobStatus,
  ExportErrorCode,
  ExportResource,
  type ExportGenerationMetadata,
  type ExportJobItem,
} from '@shipde/contracts';
import { resolveExportRuleVersion } from '@shipde/config';
import { sanitizeMetadataFilters } from './export-filters';
import { formatExportJobItem } from './export-job.view';
import { readUserRows } from './user-export.rows';
import { readWarehouseRows } from './warehouse-export.rows';
import { readAuditLogRows } from './audit-log-export.rows';
import { generateCsv } from './generators/csv.generator';
import type { CreateExportJobDto } from './exports.dto';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { CanonicalApiException } from '../auth/auth.service';
export async function processExportJob(
  prisma: PrismaService,
  rbacService: RbacService,
  merchantId: string,
  actor: ActorContext,
  jobId: string,
  dto: CreateExportJobDto
): Promise<ExportJobItem> {
  const workerId = randomUUID();
  try {
    const leaseDurationMs = 5 * 60 * 1000;
    const leaseExpiresAt = new Date(Date.now() + leaseDurationMs);

    const existingJob = await prisma.exportJob.findFirst({
      where: { id: jobId, merchant_id: merchantId },
      select: { filters: true, status: true },
    });

    if (!existingJob || existingJob.status !== ExportJobStatus.PENDING) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        ExportErrorCode.EXPORT_FAILED,
        'Tác vụ xuất dữ liệu không hợp lệ hoặc đã bị hủy'
      );
    }

    const existingFilters = (existingJob.filters as Record<string, unknown>) || {};
    const processingFilters = {
      ...existingFilters,
      __worker_lease: {
        worker_id: workerId,
        acquired_at: new Date().toISOString(),
        expires_at: leaseExpiresAt.toISOString(),
      },
    };

    const claimResult = await prisma.exportJob.updateMany({
      where: {
        id: jobId,
        merchant_id: merchantId,
        status: ExportJobStatus.PENDING,
      },
      data: {
        status: ExportJobStatus.PROCESSING,
        filters: processingFilters as unknown as Prisma.InputJsonValue,
      },
    });

    if (claimResult.count === 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        ExportErrorCode.EXPORT_FAILED,
        'Không thể khóa tác vụ để xử lý'
      );
    }

    const hasPiiUnmask = await rbacService.actorHasPermissions(actor, ['pii:unmask']);

    const ruleVersion = resolveExportRuleVersion();
    const isAudit = dto.resource === ExportResource.AUDIT_LOGS;
    const { headers, exportedRows, rowResults, truncationNote } = isAudit
      ? await readAuditLogRows(prisma, rbacService, merchantId, actor, dto)
      : dto.resource === ExportResource.WAREHOUSES
        ? await readWarehouseRows(prisma, merchantId, actor, dto, hasPiiUnmask)
        : await readUserRows(prisma, merchantId, dto, hasPiiUnmask);
    const totalRows = rowResults.length;
    const succeededRows = rowResults.filter((r) => r.status === 'succeeded').length;
    const failedRows = rowResults.filter(
      (r) => r.status === 'failed' || r.status === 'skipped'
    ).length;

    const dataPayload = JSON.stringify(exportedRows);
    const dataChecksumSha256 = createHash('sha256').update(dataPayload).digest('hex');

    // Any audit reader may download an audit file (D-A4b-4), so its filters are always masked.
    const cleanFilters = sanitizeMetadataFilters(dto.filters, hasPiiUnmask && !isAudit);

    const generatedAt = new Date().toISOString();
    const metadata: ExportGenerationMetadata = {
      export_id: jobId,
      generated_at: generatedAt,
      merchant_id: merchantId,
      requested_by: actor.userId,
      user_role: actor.role || 'MEMBER',
      resource: dto.resource,
      format: dto.format,
      filters: cleanFilters,
      rule_version: ruleVersion,
      total_rows: totalRows,
      succeeded_rows: succeededRows,
      failed_rows: failedRows,
      checksum_sha256: dataChecksumSha256,
      ...(truncationNote ? { truncation_note: truncationNote } : {}),
    };
    const fileBuffer = generateCsv(metadata, headers, exportedRows);
    const fileChecksumSha256 = createHash('sha256').update(fileBuffer).digest('hex');

    const fileExtension = dto.format;
    const fileName = `shipde_${dto.resource}_${jobId.substring(0, 8)}.${fileExtension}`;

    const updatedFilters: Record<string, unknown> = {
      ...processingFilters,
      // An audit file holds no PII, so any audit reader may download it (D-A4b-4).
      __unmasked_pii: hasPiiUnmask && !isAudit,
    };
    const completeResult = await prisma.exportJob.updateMany({
      where: {
        id: jobId,
        merchant_id: merchantId,
        status: ExportJobStatus.PROCESSING,
        filters: { path: ['__worker_lease', 'worker_id'], equals: workerId },
      },
      data: {
        status: ExportJobStatus.COMPLETED,
        filters: updatedFilters as unknown as Prisma.InputJsonValue,
        total_rows: totalRows,
        processed_rows: totalRows,
        succeeded_rows: succeededRows,
        failed_rows: failedRows,
        row_results: rowResults as unknown as Prisma.InputJsonValue,
        generation_metadata: metadata as unknown as Prisma.InputJsonValue,
        file_name: fileName,
        file_size_bytes: fileBuffer.byteLength,
        checksum_sha256: fileChecksumSha256,
        file_data: fileBuffer,
        completed_at: new Date(),
      },
    });

    if (completeResult.count === 0) {
      const staleJob = await prisma.exportJob.findFirst({
        where: { id: jobId, merchant_id: merchantId },
        select: { error_message: true },
      });
      throw new CanonicalApiException(
        HttpStatus.REQUEST_TIMEOUT,
        ExportErrorCode.PROCESSING_TIMEOUT,
        staleJob?.error_message || 'Tác vụ đã bị thu hồi do quá thời gian xử lý'
      );
    }

    const updatedJob = await prisma.exportJob.findFirst({
      where: { id: jobId, merchant_id: merchantId },
      omit: { file_data: true },
    });

    return formatExportJobItem(updatedJob, metadata, hasPiiUnmask);
  } catch (err: any) {
    const isCanonical = err instanceof CanonicalApiException;
    const safeErrorCode = isCanonical ? err.code : ExportErrorCode.EXPORT_FAILED;
    const safeErrorMessage = isCanonical
      ? err.message
      : 'Lỗi xử lý tạo tệp xuất dữ liệu. Vui lòng thử lại sau.';

    // A rejected/stale worker cannot fail a job owned by another worker.
    await prisma.exportJob.updateMany({
      where: {
        id: jobId,
        merchant_id: merchantId,
        status: ExportJobStatus.PROCESSING,
        filters: { path: ['__worker_lease', 'worker_id'], equals: workerId },
      },
      data: {
        status: ExportJobStatus.FAILED,
        error_code: safeErrorCode,
        error_message: safeErrorMessage,
        completed_at: new Date(),
      },
    });
    // A non-HTTP failure (such as a database read) reaches ExportsExceptionFilter unchanged, which
    // answers the declared 503 SERVICE_UNAVAILABLE with retryable: true.
    throw err;
  }
}
