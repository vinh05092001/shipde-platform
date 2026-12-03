import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { RawSourceFile } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import { assertRawImportId, notFound } from './raw-import-input';
import {
  integrityFailed,
  isMissingObject,
  storageUnavailable,
  verifyIntegrity,
  type IntegrityVerdict,
} from './raw-import-integrity';

export const RAW_IMPORT_PERMISSION = 'reconciliation:import_settlement_bank';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DownloadContext = { actor: ActorContext; correlationId: string; clientIp: string };

/** A client correlation id is logged only when it is a UUID (it may hold a phone number). */
function logCorrelation(id: string): string {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

const ipHash = (ip: string) => createHash('sha256').update(ip).digest('hex').slice(0, 16);

/** FEAT-IMP-01 A2: authorized download of the exact stored bytes after a re-hash (D11, D12). */
@Injectable()
export class RawImportDownloadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(StorageService) private readonly storage: StorageService
  ) {}

  async download(id: string, ctx: DownloadContext): Promise<{ row: RawSourceFile; bytes: Buffer }> {
    const row = await this.authorizedRow(id, ctx.actor);
    let bytes: Buffer | null;
    try {
      bytes = await this.storage.getObject(row.storage_path);
    } catch (err) {
      if (!isMissingObject(err)) throw storageUnavailable();
      bytes = null;
    }
    const verdict = verifyIntegrity(bytes, row);
    if (!verdict.ok || !bytes) {
      await this.recordIntegrityFailure(row, verdict, ctx);
      throw integrityFailed();
    }
    // Restricted data: no bytes leave without their audit row (fails closed if it cannot be written).
    await this.prisma.auditLog.create({
      data: {
        merchant_id: row.merchant_id,
        user_id: ctx.actor.userId,
        actor: ctx.actor.role ?? null,
        action: 'RAW_IMPORT_DOWNLOADED',
        entity_type: 'raw_source_file',
        entity_id: row.id,
        reason: auditCorrelationReason(ctx.correlationId),
        ip_address: ipHash(ctx.clientIp),
        new_value: { source_type: row.source_type, size_bytes: row.size_bytes, sha256: row.sha256 },
      },
    });
    return { row, bytes };
  }

  /**
   * Session validity, permission and the tenant row in one RepeatableRead snapshot with ordinary
   * reads (a read-only route takes no FOR UPDATE locks). Authorization comes before the id check.
   */
  private authorizedRow(id: string, actor: ActorContext): Promise<RawSourceFile> {
    return this.prisma.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(RAW_IMPORT_PERMISSION)) {
          throw new CanonicalApiException(
            HttpStatus.FORBIDDEN,
            'FORBIDDEN',
            'Bạn không có quyền thực hiện thao tác này',
            false
          );
        }
        assertRawImportId(id);
        const row = await tx.rawSourceFile.findFirst({
          where: { id, merchant_id: actor.merchantId },
        });
        if (!row) throw notFound();
        return row;
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  /** One structured log line always; one audit row when the database accepts it. */
  private async recordIntegrityFailure(
    row: RawSourceFile,
    verdict: IntegrityVerdict,
    ctx: DownloadContext
  ) {
    const reason = verdict.ok ? 'OBJECT_MISSING' : verdict.reason;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Raw import integrity check failed',
        correlationId: logCorrelation(ctx.correlationId),
        metadata: { raw_import_id: row.id, reason },
      })
    );
    try {
      await this.prisma.auditLog.create({
        data: {
          merchant_id: row.merchant_id,
          user_id: ctx.actor.userId,
          actor: ctx.actor.role ?? null,
          action: 'RAW_IMPORT_INTEGRITY_FAILED',
          entity_type: 'raw_source_file',
          entity_id: row.id,
          reason: auditCorrelationReason(ctx.correlationId),
          ip_address: ipHash(ctx.clientIp),
          new_value: {
            reason,
            expected_sha256: row.sha256,
            expected_size_bytes: row.size_bytes,
            observed_sha256: verdict.ok ? null : verdict.observed_sha256,
            observed_size_bytes: verdict.ok ? null : verdict.observed_size_bytes,
          },
        },
      });
    } catch (err) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Raw import integrity audit write failed',
          correlationId: logCorrelation(ctx.correlationId),
          metadata: { error: err instanceof Error ? err.constructor.name : typeof err },
        })
      );
    }
  }
}
