import { Injectable, Inject, HttpStatus, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  ExportAuditEvent,
  ExportResource,
  ExportFormat,
  ExportErrorCode,
  ExportJobStatus,
  type CreateExportJobResponse,
  type ExportJobResponse,
  type ExportJobListResponse,
} from '@shipde/contracts';
import { resolveExportJobTtlSeconds, resolveExportRuleVersion } from '@shipde/config';
import { exportAudit } from './export-audit';
import { reserveExportJob } from './export-request.store';
import { processExportJob } from './export-job.executor';
import { sanitizeMetadataFilters } from './export-filters';
import { formatExportJobItem } from './export-job.view';
import type { CreateExportJobDto } from './exports.dto';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { APP_CONFIG } from '../config.token';
import { throttleBuckets } from '../throttle/throttle.guard';
import { resolveThrottlePolicy } from '../throttle/throttle.policy';
import type { AppConfig } from '@shipde/config';
import { isUuid } from '../branches/branches.service';
import { assertWarehouseDownloadScope, redactWarehouseRowResults } from './warehouse-export.rows';
import { auditCorrelationId } from '../audit/audit-correlation';
import { assertAuditExportReader, canReadAuditExports } from './audit-log-export.rows';
import { readExportHistory } from './export-history';
import type { ExportHistoryQuery } from './export-history.query';
import { requireCapability } from '../auth/capability-gate';

/** The capability each exportable resource requires, checked on create, inspect and download. */
const EXPORT_PERMISSIONS: Record<string, string> = {
  [ExportResource.USERS]: 'iam:manage_users',
  [ExportResource.WAREHOUSES]: 'iam:shop_config',
  // Audit logs also need the full reader rule, applied by authorize and mayExport (D-A4b-1).
  [ExportResource.AUDIT_LOGS]: 'audit:view',
};

@Injectable()
export class ExportsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbacService: RbacService,
    @Optional() @Inject(RateLimitService) private readonly limits?: RateLimitService,
    @Optional() @Inject(APP_CONFIG) private readonly config?: AppConfig
  ) {}

  /**
   * Daily export quota per shop (P0-2), counted only once the export is authorized so a member
   * without the permission, or a revoked session, cannot use up the shop's quota (review P2-2).
   * Fails closed: an unusable Redis answers 503.
   */
  private async consumeShopExportQuota(merchantId: string): Promise<void> {
    if (!this.limits) return;
    const rule = resolveThrottlePolicy(this.config).exportTenantDaily;
    const now = Date.now();
    const result = await this.limits.consumeQuota(
      throttleBuckets('export-shop', [rule], { ip: '', merchantId }, now),
      now
    );
    if ('unavailable' in result)
      throw new CanonicalApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SERVICE_UNAVAILABLE',
        'Dịch vụ tạm thời gián đoạn. Vui lòng thử lại sau.',
        true,
        undefined,
        undefined,
        30
      );
    if (!result.allowed)
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        'Cửa hàng đã dùng hết lượt xuất dữ liệu trong ngày. Vui lòng thử lại vào ngày mai.',
        true,
        `Vui lòng chờ ${result.retryAfterSeconds} giây trước khi thử lại`,
        undefined,
        result.retryAfterSeconds
      );
  }

  private async authorize(actor: ActorContext, resource: string, format: string) {
    const permission = Object.hasOwn(EXPORT_PERMISSIONS, resource)
      ? EXPORT_PERMISSIONS[resource]
      : undefined;
    if (!permission)
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        ExportErrorCode.UNSUPPORTED_RESOURCE,
        'Chỉ hỗ trợ xuất người dùng, kho hàng hoặc nhật ký kiểm toán'
      );
    if (format !== ExportFormat.CSV)
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        ExportErrorCode.UNSUPPORTED_FORMAT,
        'Chỉ hỗ trợ định dạng CSV'
      );
    if (resource === ExportResource.AUDIT_LOGS) {
      await assertAuditExportReader(this.prisma, this.rbacService, actor);
      return;
    }
    if (!(await this.rbacService.actorHasPermissions(actor, [permission]))) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        ExportErrorCode.FORBIDDEN,
        `Tài khoản không có quyền thực hiện xuất dữ liệu cho tài nguyên '${resource}' (yêu cầu quyền: ${permission})`
      );
    }
  }

  async createExportJob(
    merchantId: string,
    actor: ActorContext,
    dto: CreateExportJobDto,
    clientIp: string,
    correlationId: string,
    idempotencyKey?: string
  ): Promise<CreateExportJobResponse> {
    await this.authorize(actor, dto.resource, dto.format);
    // FEAT-ADM-06 D4: a new general export (users, warehouses, audit logs) needs DATA_EXPORT.
    // Listing and downloading jobs created earlier stay open. No COD export runs through here (D1).
    // Checked before the shop export quota, so a refused shop does not use up its quota.
    await requireCapability(this.prisma, merchantId, 'DATA_EXPORT', actor);
    await this.consumeShopExportQuota(merchantId);
    const ttlSeconds = resolveExportJobTtlSeconds();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const ruleVersion = resolveExportRuleVersion();

    const hasPiiUnmask = await this.rbacService.actorHasPermissions(actor, ['pii:unmask']);
    const sanitizedFilters = sanitizeMetadataFilters(dto.filters, hasPiiUnmask);
    const persistedFilters = {
      ...(hasPiiUnmask ? dto.filters || {} : sanitizedFilters),
      __unmasked_pii: hasPiiUnmask,
    };
    const jobId = randomUUID();

    const createPayload = {
      id: jobId,
      merchant_id: merchantId,
      user_id: actor.userId,
      resource: dto.resource,
      format: dto.format,
      status: ExportJobStatus.PENDING,
      filters: persistedFilters as unknown as Prisma.InputJsonValue,
      rule_version: ruleVersion,
      expires_at: expiresAt,
    };

    const replayId = await this.prisma.$transaction(async (tx) => {
      const existing = await reserveExportJob(tx, createPayload, dto, idempotencyKey);
      if (existing) return existing;
      await tx.auditLog.create({
        data: exportAudit(
          actor,
          ExportAuditEvent.EXPORT_REQUESTED,
          jobId,
          clientIp,
          correlationId,
          {
            resource: dto.resource,
            format: dto.format,
            filters: dto.filters,
            rule_version: ruleVersion,
            sync: true,
            correlation_id: auditCorrelationId(correlationId),
          }
        ),
      });
    });
    if (replayId) return this.getExportJob(merchantId, actor, replayId, correlationId);
    const data = await processExportJob(
      this.prisma,
      this.rbacService,
      merchantId,
      actor,
      jobId,
      dto
    );
    return { data, meta: { correlation_id: correlationId, timestamp: new Date().toISOString() } };
  }

  private async findJob(merchantId: string, jobId: string, includeFile = false) {
    const job =
      isUuid(jobId) && jobId === jobId.trim()
        ? await this.prisma.exportJob.findFirst({
            where: { id: jobId, merchant_id: merchantId },
            omit: { file_data: !includeFile },
          })
        : null;

    if (!job) {
      throw new CanonicalApiException(
        HttpStatus.NOT_FOUND,
        ExportErrorCode.EXPORT_NOT_FOUND,
        'Tác vụ xuất dữ liệu không tồn tại hoặc không thuộc cửa hàng của bạn'
      );
    }

    return job;
  }

  /** Whether the viewer can export the resource now, without throwing a 403 (D-A4-1, D-A4b-1). */
  private async mayExport(actor: ActorContext, resource: string, permission: string) {
    if (!(await this.rbacService.actorHasPermissions(actor, [permission]))) return false;
    return (
      resource !== ExportResource.AUDIT_LOGS ||
      canReadAuditExports(this.prisma, this.rbacService, actor)
    );
  }

  /** Lists retained jobs for the resources the viewer can export now (D-A4-1). */
  async listExportJobs(
    merchantId: string,
    actor: ActorContext,
    query: ExportHistoryQuery,
    correlationId: string
  ): Promise<ExportJobListResponse> {
    const resources: ExportResource[] = [];
    for (const [resource, permission] of Object.entries(EXPORT_PERMISSIONS)) {
      if (query.resource && query.resource !== resource) continue;
      if (await this.mayExport(actor, resource, permission))
        resources.push(resource as ExportResource);
    }
    if (resources.length === 0)
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        ExportErrorCode.FORBIDDEN,
        'Tài khoản không có quyền xem lịch sử xuất dữ liệu cho tài nguyên này'
      );
    const hasPiiUnmask = await this.rbacService.actorHasPermissions(actor, ['pii:unmask']);
    const data = await readExportHistory(
      this.prisma,
      merchantId,
      { resources, hasPiiUnmask },
      query
    );
    return { data, meta: { correlation_id: correlationId, timestamp: new Date().toISOString() } };
  }

  async getExportJob(
    merchantId: string,
    actor: ActorContext,
    jobId: string,
    correlationId: string
  ): Promise<ExportJobResponse> {
    const job = await this.findJob(merchantId, jobId);
    await this.authorize(actor, job.resource, job.format);
    if (job.resource === ExportResource.WAREHOUSES) {
      const rowResults = await redactWarehouseRowResults(
        this.prisma,
        merchantId,
        actor,
        job.row_results
      );
      job.row_results = rowResults as unknown as Prisma.JsonValue;
    }
    const hasPiiUnmask = await this.rbacService.actorHasPermissions(actor, ['pii:unmask']);

    return {
      data: formatExportJobItem(job, undefined, hasPiiUnmask),
      meta: {
        correlation_id: correlationId,
        timestamp: new Date().toISOString(),
      },
    };
  }

  async downloadExport(
    merchantId: string,
    actor: ActorContext,
    jobId: string,
    clientIp: string,
    correlationId: string
  ): Promise<{
    fileBuffer: Buffer;
    fileName: string;
    mimeType: string;
    checksum: string;
    fileSize: number;
  }> {
    const job = await this.findJob(merchantId, jobId, true);
    if (job.expires_at && new Date() > job.expires_at) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        ExportErrorCode.EXPORT_EXPIRED,
        'Tệp xuất dữ liệu đã hết hạn lưu trữ và không còn khả dụng để tải xuống'
      );
    }

    await this.authorize(actor, job.resource, job.format);
    const jobFilters = (job.filters as Record<string, unknown>) || {};
    const isExplicitlyMasked = jobFilters.__unmasked_pii === false;
    if (!isExplicitlyMasked) {
      const hasPiiUnmask = await this.rbacService.actorHasPermissions(actor, ['pii:unmask']);
      if (!hasPiiUnmask) {
        throw new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          ExportErrorCode.FORBIDDEN,
          'Tài khoản của bạn không có quyền xem dữ liệu định danh PII (yêu cầu quyền pii:unmask)'
        );
      }
    }

    if (job.status === ExportJobStatus.PENDING || job.status === ExportJobStatus.PROCESSING) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        ExportErrorCode.EXPORT_NOT_READY,
        'Tác vụ xuất dữ liệu đang được xử lý, vui lòng thử lại sau giây lát'
      );
    }
    if (job.status === ExportJobStatus.FAILED) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        ExportErrorCode.EXPORT_FAILED,
        job.error_message || 'Tác vụ xuất dữ liệu đã thất bại, vui lòng tạo yêu cầu xuất mới'
      );
    }

    if (job.resource === ExportResource.WAREHOUSES) {
      await assertWarehouseDownloadScope(this.prisma, merchantId, actor, job.row_results);
    }
    if (!job.file_data) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        ExportErrorCode.EXPORT_EXPIRED,
        'Không tìm thấy nội dung tệp xuất dữ liệu, vui lòng tạo yêu cầu xuất mới'
      );
    }

    const fileBuffer = Buffer.from(job.file_data);
    const {
      __unmasked_pii: _unmasked,
      __effective_scopes: _scopes,
      __worker_lease: _lease,
      ...auditFilters
    } = jobFilters;

    await this.prisma.auditLog.create({
      data: exportAudit(
        actor,
        ExportAuditEvent.EXPORT_DOWNLOADED,
        job.id,
        clientIp,
        correlationId,
        {
          resource: job.resource,
          format: job.format,
          filters: auditFilters,
          file_name: job.file_name,
          file_size_bytes: job.file_size_bytes,
          checksum_sha256: job.checksum_sha256,
        }
      ),
    });
    return {
      fileBuffer,
      fileName: job.file_name || `export_${job.id.substring(0, 8)}.${job.format}`,
      mimeType: 'text/csv; charset=utf-8',
      checksum: job.checksum_sha256 || '',
      fileSize: job.file_size_bytes || fileBuffer.byteLength,
    };
  }
}
