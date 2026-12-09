import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { RawImportLineageView } from '@shipde/contracts';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { PrismaService } from '../prisma/prisma.service';
import { assertRawImportId, notFound } from './raw-import-input';
import {
  decideSupersede,
  type LineageFile,
  lineageConflict,
  lineageView,
  MAX_REVISION,
  sameFile,
} from './raw-import-lineage';
import type { UploadContext } from './raw-imports.service';
import {
  canReadSourceType,
  canWriteSourceType,
  orderFileForbidden,
} from './raw-import-source-access';

/** The caller's live permissions decide which source types it may supersede (review P1-3). */
export type SupersedeContext = UploadContext & { permissions: ReadonlySet<string> };

type Db = Prisma.TransactionClient | PrismaService;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** D17: what a normalized record cites for its raw source (DATA-LIFECYCLE-IMPORTS Lineage). */
export type RawSourceLineageRef = {
  source_file_id: string;
  revision: number;
  lineage_id: string;
  current_raw_import_id: string;
  superseded: boolean;
};

/** FEAT-IMP-01 A3: supersede links between immutable raw files and the lineage read (D14–D17). */
@Injectable()
export class RawImportLineageService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** D15: replace current file `id` with `replacementId`; 201 new link or 200 exact replay. */
  async supersede(id: string, replacementId: string, ctx: SupersedeContext) {
    assertRawImportId(id);
    const currentId = id.toLowerCase();
    if (currentId === replacementId) throw sameFile();
    const merchantId = ctx.actor.merchantId;
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Both rows locked in id order before any link is read: concurrent commands serialize.
        const files = await tx.$queryRaw<LineageFile[]>`
          SELECT id::text AS id, source_type FROM raw_source_files
          WHERE merchant_id = ${merchantId}::uuid AND id IN (${currentId}::uuid, ${replacementId}::uuid)
          ORDER BY id FOR UPDATE`;
        const current = files.find((f) => f.id === currentId);
        const replacement = files.find((f) => f.id === replacementId);
        if (!current || !replacement) throw notFound();
        // P1-3: an order file the caller may not read stays hidden (404); one it may read but
        // not create is refused (403). Both checks run before any link is read or written.
        for (const file of [current, replacement]) {
          if (!canReadSourceType(ctx.permissions, file.source_type)) throw notFound();
        }
        for (const file of [current, replacement]) {
          if (!canWriteSourceType(ctx.permissions, file.source_type)) throw orderFileForbidden();
        }
        const ids = [currentId, replacementId];
        const links = await tx.rawSourceFileRevision.findMany({
          where: {
            merchant_id: merchantId,
            OR: [
              { raw_source_file_id: { in: ids } },
              { supersedes_raw_source_file_id: { in: ids } },
            ],
          },
        });
        const decision = decideSupersede(current, replacement, links);
        if (decision.kind === 'create') {
          await tx.rawSourceFileRevision.create({
            data: {
              merchant_id: merchantId,
              source_type: current.source_type,
              lineage_id: decision.lineageId,
              raw_source_file_id: replacementId,
              supersedes_raw_source_file_id: currentId,
              revision: decision.revision,
              linked_by_user_id: ctx.actor.userId,
            },
          });
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: ctx.actor.userId,
              actor: ctx.actor.role ?? null,
              action: 'RAW_IMPORT_SUPERSEDED',
              entity_type: 'raw_source_file',
              entity_id: currentId,
              reason: auditCorrelationReason(ctx.correlationId),
              ip_address: createHash('sha256').update(ctx.clientIp).digest('hex').slice(0, 16),
              new_value: {
                replacement_raw_import_id: replacementId,
                lineage_id: decision.lineageId,
                revision: decision.revision,
              },
            },
          });
        }
        const view = await this.readLineage(tx, merchantId, replacementId);
        if (!view) throw lineageConflict();
        return { ...view, replayed: decision.kind === 'replay' };
      });
    } catch (err) {
      // A unique link index the row locks did not cover: the chain moved; a retry re-reads it.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw lineageConflict();
      }
      throw err;
    }
  }

  /**
   * D16: the lineage read; 404 for a foreign, missing or malformed id, or for a file whose source
   * type the caller may not read (P1-3: order files need order:view + pii:unmask).
   */
  async lineage(
    merchantId: string,
    id: string,
    readableTypes: readonly string[]
  ): Promise<RawImportLineageView> {
    assertRawImportId(id);
    const file = await this.prisma.rawSourceFile.findFirst({
      where: { id: id.toLowerCase(), merchant_id: merchantId },
      select: { id: true, source_type: true },
    });
    if (!file || !readableTypes.includes(file.source_type)) throw notFound();
    const view = await this.readLineage(this.prisma, merchantId, id.toLowerCase());
    if (!view) throw notFound();
    return view;
  }

  /** D17 handoff for FEAT-IMP-02: the cited (source_file_id, revision); null if not this tenant's. */
  async resolve(merchantId: string, rawImportId: string): Promise<RawSourceLineageRef | null> {
    if (!UUID_RE.test(rawImportId)) return null;
    const view = await this.readLineage(this.prisma, merchantId, rawImportId.toLowerCase());
    if (!view) return null;
    return {
      source_file_id: view.raw_import_id,
      revision: view.revision,
      lineage_id: view.lineage.lineage_id,
      current_raw_import_id: view.lineage.current_raw_import_id,
      superseded: !view.is_current,
    };
  }

  private async readLineage(db: Db, merchantId: string, id: string) {
    const file = await db.rawSourceFile.findFirst({
      where: { id, merchant_id: merchantId },
      select: { id: true, source_type: true },
    });
    if (!file) return null;
    const link = await db.rawSourceFileRevision.findFirst({
      where: { raw_source_file_id: id, merchant_id: merchantId },
      select: { lineage_id: true },
    });
    const lineageId = link?.lineage_id ?? id;
    const root =
      lineageId === id
        ? file
        : await db.rawSourceFile.findFirst({
            where: { id: lineageId, merchant_id: merchantId },
            select: { id: true, source_type: true },
          });
    if (!root) return null;
    const links = await db.rawSourceFileRevision.findMany({
      where: { lineage_id: lineageId, merchant_id: merchantId },
      orderBy: { revision: 'asc' },
      take: MAX_REVISION,
    });
    return lineageView(id, root, links);
  }
}
