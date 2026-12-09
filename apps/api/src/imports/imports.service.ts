import { randomUUID } from 'node:crypto';
import { Injectable, HttpStatus, Inject, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { ImportStatus } from '@shipde/contracts';
import { importTemplate } from './imports.constants';
import { generateCsv } from './imports.parser';
import type { UploadImportDto, ListImportRowsDto, ListImportsDto } from './imports.dto';
import { checkFile } from './import-file';
import { IMPORT_RULE_VERSIONS } from './import-mapping';
import { findReplay } from './import-replay';
import { auditImport } from './import-audit';
import { findImport, formatImportDetail } from './import-detail';
import { promoteImport } from './import-promotion';
import { ImportWorker } from './import-worker';
import { listImports, listImportRows, exportIssuesCsv } from './import-queries';
import { requireCapability } from '../auth/capability-gate';
const RECOVERY_SWEEP_INTERVAL_MS = 30 * 1000;

@Injectable()
export class ImportsService implements OnModuleInit, OnModuleDestroy {
  private readonly worker: ImportWorker;
  private sweepTimer?: NodeJS.Timeout;
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StorageService) private readonly storageService: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {
    this.worker = new ImportWorker(prisma, storageService);
  }

  // Background recovery: claims stranded UPLOADED/expired VALIDATING imports without client reads.
  onModuleInit(): void {
    this.sweepTimer = setInterval(
      () => void this.recoverStaleImports(),
      RECOVERY_SWEEP_INTERVAL_MS
    );
    this.sweepTimer.unref();
  }
  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
  }
  recoverStaleImports(): Promise<void> {
    return this.worker.recoverStale().catch(() => {
      console.error('[ImportsService] Import recovery sweep failed', { code: 'RECOVERY_ERROR' });
    });
  }

  getTemplate(templateType: string, format = 'csv') {
    const template = importTemplate(templateType);
    if (format !== 'csv')
      throw new CanonicalApiException(400, 'INVALID_FILE_TYPE', 'Chỉ hỗ trợ định dạng .csv', false);
    const headers = template.columns.map((c) => c.key);
    const csvStr = generateCsv(headers, template.sampleRows);
    return {
      buffer: Buffer.from(csvStr, 'utf8'),
      mimeType: 'text/csv',
      fileName: `template_${templateType}.csv`,
    };
  }
  public async uploadAndProcess(
    merchantId: string,
    actor: ActorContext,
    dto: UploadImportDto,
    fileBuffer: Buffer,
    fileName: string,
    mimeType: string,
    idempotencyKey?: string,
    correlationId?: string,
    clientIp?: string
  ): Promise<{ statusCode: number; data: any; meta: any }> {
    importTemplate(dto.template_type);
    const { hash: fileHash, scan } = checkFile(this.config, fileBuffer, fileName, mimeType);
    let storagePathForCompensation: string | null = null;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        // FEAT-ADM-06 D4: a new import needs BULK_IMPORT; reading earlier imports never does.
        await requireCapability(tx, merchantId, 'BULK_IMPORT', actor);

        const replay = await findReplay(
          tx,
          merchantId,
          dto.template_type,
          fileHash,
          idempotencyKey
        );
        if (replay) return { replay: await formatImportDetail(tx, replay, correlationId) };
        // Determine Next Immutable Revision under the lock
        const latestRevisionRecord = await tx.import.findFirst({
          where: {
            merchant_id: merchantId,
            template_type: dto.template_type,
          },
          orderBy: { revision: 'desc' },
          select: { revision: true },
        });
        const nextRevision = (latestRevisionRecord?.revision ?? 0) + 1;

        // Private storage persistence (fails closed). Each attempt writes its own key, so the
        // compensation of a rolled-back attempt can never delete a later retry's object.
        const storageKey = `imports/${merchantId}/${dto.template_type}/rev${nextRevision}_${fileHash}_${randomUUID()}.dat`;
        const storagePath = this.storageService.objectPath(storageKey);
        storagePathForCompensation = storagePath;
        try {
          await this.storageService.putObject(storageKey, fileBuffer, mimeType);
        } catch {
          console.error('[ImportsService] Private storage write failed', {
            correlationId,
            code: 'STORAGE_ERROR',
          });
          throw new CanonicalApiException(
            HttpStatus.INTERNAL_SERVER_ERROR,
            'STORAGE_ERROR',
            'Không thể lưu trữ tệp tin tải lên',
            false
          );
        }

        // Create durable import record in UPLOADED status (Finding 19 & STATE-MACHINES.md)
        const imp = await tx.import.create({
          data: {
            merchant_id: merchantId,
            template_type: dto.template_type,
            file_name: fileName || `import_${dto.template_type}_rev${nextRevision}.csv`,
            file_size: fileBuffer.length,
            file_hash: fileHash,
            mime_type: mimeType || 'text/csv',
            storage_path: storagePath,
            status: ImportStatus.UPLOADED,
            revision: nextRevision,
            idempotency_key: idempotencyKey || null,
            total_rows: 0,
            valid_rows: 0,
            error_rows: 0,
            warning_rows: 0,
            control_totals: {},
            header_mapping: IMPORT_RULE_VERSIONS,
            created_by_user_id: actor.userId || null,
          },
        });

        await auditImport(
          tx,
          merchantId,
          actor,
          correlationId,
          clientIp,
          'IMPORT_UPLOADED',
          'import',
          imp.id,
          {
            template_type: imp.template_type,
            revision: imp.revision,
            file_hash: imp.file_hash,
            status: imp.status,
            malware_scan: scan,
          }
        );
        return { record: imp };
      });
      if (result.replay) return { statusCode: 200, ...result.replay };
      storagePathForCompensation = null;
      this.worker.start(merchantId, result.record.id, actor, correlationId, clientIp);
      return {
        statusCode: 202,
        ...(await formatImportDetail(this.prisma, result.record, correlationId)),
      };
    } catch (err: any) {
      // Compensating cleanup: never leave untracked storage objects when the registration
      // transaction rolls back (the durable record that would track them is gone).
      if (storagePathForCompensation) {
        await this.discardUncommittedObject(merchantId, storagePathForCompensation);
      }
      if (err instanceof CanonicalApiException) {
        throw err;
      }
      // Translate database unique constraint conflicts into canonical 409
      if (err?.code === 'P2002') {
        throw new CanonicalApiException(
          HttpStatus.CONFLICT,
          'IDEMPOTENCY_CONFLICT',
          'Xảy ra xung đột bản ghi hoặc khóa bất biến trùng lặp trong phiên đồng thời',
          false
        );
      }
      throw err;
    }
  }

  // The commit outcome can be uncertain: delete only an object no committed import references.
  private async discardUncommittedObject(merchantId: string, storagePath: string) {
    try {
      const committed = await this.prisma.import.findFirst({
        where: { merchant_id: merchantId, storage_path: storagePath },
        select: { id: true },
      });
      if (committed) return;
    } catch {
      return; // Cannot verify: keep the object rather than risk deleting a committed one.
    }
    await this.storageService.discardObject(storagePath);
  }

  async promoteImport(id: string, actor: ActorContext, correlationId: string, clientIp?: string) {
    // FEAT-ADM-06 D4: promotion writes the imported rows, so it needs BULK_IMPORT.
    await requireCapability(this.prisma, actor.merchantId, 'BULK_IMPORT', actor);
    return promoteImport(this.prisma, this.rbac, id, actor, correlationId, clientIp);
  }
  async getImportDetail(id: string, merchantId: string, correlationId?: string) {
    const imp = await findImport(this.prisma, merchantId, id);
    return formatImportDetail(this.prisma, imp, correlationId);
  }
  listImports(merchantId: string, filter: ListImportsDto, correlationId?: string) {
    return listImports(this.prisma, merchantId, filter, correlationId);
  }
  listImportRows(
    id: string,
    merchantId: string,
    filter: ListImportRowsDto,
    correlationId?: string
  ) {
    return listImportRows(this.prisma, id, merchantId, filter, correlationId);
  }
  exportIssuesCsv(id: string, merchantId: string, correlationId?: string) {
    return exportIssuesCsv(this.prisma, id, merchantId, correlationId);
  }
}
