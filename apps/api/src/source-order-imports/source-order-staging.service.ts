import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
import { checkFile } from '../imports/import-file';
import { ORDER_CREATE } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import {
  analyseForStaging,
  revisionFacts,
  revisionView,
  ROW_CHUNK,
  stagedRow,
  type Revision,
} from './source-order-staging';
import { requireCapability } from '../auth/capability-gate';

export type StagingActor = ActorContext & { merchantId: string; userId: string };
export type StagingInput = { bytes: Buffer; text: string; fileName: string };

/** FEAT-IMP-03 A2: stage a source-order file as a STAGED or BLOCKED revision with its rows (D9–D14). */
@Injectable()
export class SourceOrderStagingService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  async stage(
    actor: StagingActor,
    input: StagingInput,
    correlationId: string
  ): Promise<{ created: boolean; data: Revision }> {
    // D13: size, type and malware scan (fail closed), then the A1 profile; a file-level problem
    // is refused whole before anything is stored (D9).
    const { hash } = checkFile(this.config, input.bytes, input.fileName, 'text/csv');
    const { profile, rows } = analyseForStaging(input.text);
    const { merchantId, userId } = actor;
    let storagePath: string | null = null;
    try {
      return await this.db.$transaction(
        async (tx) => {
          // D12: the shop lock serializes revision numbers and replay.
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          await this.rbac.lockAndAuthorizeActor(tx, actor, [ORDER_CREATE]);
          // FEAT-ADM-06 D4: staging a source-order file needs BULK_IMPORT.
          await requireCapability(tx, merchantId, 'BULK_IMPORT', actor);
          const where = { merchant_id: merchantId };
          const same = await tx.sourceOrderImport.findFirst({
            where: { ...where, file_sha256: hash },
          });
          if (same) return { created: false, data: revisionView(same) };
          const last = await tx.sourceOrderImport.findFirst({
            where,
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });
          const key = `source-order-imports/${merchantId}/${randomUUID()}.csv`;
          storagePath = this.storage.objectPath(key);
          await this.storage.putObject(key, input.bytes, 'text/csv').catch(() => {
            throw new CanonicalApiException(
              503,
              'STORAGE_UNAVAILABLE',
              'Chưa lưu được tệp đơn nguồn, vui lòng thử lại',
              true
            );
          });
          const facts = {
            revision: (last?.revision ?? 0) + 1,
            ...revisionFacts(profile, input.bytes.length, hash),
          };
          const row = await tx.sourceOrderImport.create({
            data: {
              ...where,
              ...facts,
              expected_cod_total_vnd: BigInt(facts.expected_cod_total_vnd),
              file_name: input.fileName,
              storage_path: storagePath,
              // The A1 profile as answered for these bytes, without any cell value (D10).
              profile: {
                file_sha256: hash,
                file_bytes: input.bytes.length,
                ...profile,
              } as unknown as Prisma.InputJsonObject,
              created_by: userId,
            },
          });
          for (let i = 0; i < rows.length; i += ROW_CHUNK) {
            await tx.sourceOrderImportRow.createMany({
              data: rows.slice(i, i + ROW_CHUNK).map((r) => stagedRow(merchantId, row.id, r)),
            });
          }
          // D14: no file name, cell value or column name in the audit row.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: `source_order_import.${row.status.toLowerCase()}`,
              entity_type: 'source_order_import',
              entity_id: row.id,
              new_value: facts,
              reason: auditCorrelationReason(correlationId),
            },
          });
          return { created: true, data: revisionView(row) };
        },
        { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 120_000 }
      );
    } catch (err) {
      if (storagePath) await this.discardUncommitted(merchantId, storagePath);
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(409, 'CONFLICT', 'Tệp vừa được nhập, hãy thử lại', true);
      }
      throw err;
    }
  }

  /** The commit outcome can be uncertain: delete only an object no committed revision references. */
  private async discardUncommitted(merchantId: string, storagePath: string) {
    try {
      const kept = await this.db.sourceOrderImport.findFirst({
        where: { merchant_id: merchantId, storage_path: storagePath },
        select: { id: true },
      });
      if (kept) return;
    } catch {
      return;
    }
    await this.storage.discardObject(storagePath);
  }
}
