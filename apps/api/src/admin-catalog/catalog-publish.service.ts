import { Inject, Injectable } from '@nestjs/common';
import type { CarrierCatalogPublishResponse } from '@shipde/contracts';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { LIVE_CATALOG_POINTER_ID } from '../carrier-catalog/live-revision';
import { PrismaService } from '../prisma/prisma.service';
import {
  authorizeCatalogWrite,
  authorizeOperator,
  type PlatformActor,
} from './admin-catalog.service';
import { isCompleteDraft } from './catalog-completeness';
import { invalid, isRevisionId, lockCatalogDraft } from './catalog-drafts';

function draftNotFound() {
  return new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bản nháp danh mục');
}

@Injectable()
export class CatalogPublishService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async publish(
    actor: PlatformActor,
    revision: string,
    body: string | null,
    correlationId: string
  ): Promise<CarrierCatalogPublishResponse['data']> {
    return this.db.$transaction(
      async (tx) => {
        await authorizeCatalogWrite(tx, actor);
        if (!isRevisionId(revision)) throw draftNotFound();
        if (body === null || !/^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/.test(body)) {
          throw invalid([{ field: 'body', code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]);
        }

        // Lock the pointer before the draft. A waiting publisher sees the committed predecessor.
        const [live] = await tx.$queryRaw<Array<{ catalog_revision: string }>>`
        SELECT catalog_revision FROM carrier_catalog_live WHERE id = ${LIVE_CATALOG_POINTER_ID} FOR UPDATE`;
        if (!live) throw new Error('Missing live catalog pointer');
        const draft = await lockCatalogDraft(tx, revision);
        await authorizeOperator(tx, actor);
        if (!draft) throw draftNotFound();

        const result = {
          catalog_revision: revision,
          previous_live_revision: draft.source_revision,
          status: 'PUBLISHED' as const,
        };
        if (draft.status === 'PUBLISHED') {
          await tx.carrierCatalogPublication.findUniqueOrThrow({
            where: { catalogRevision: revision, previousLiveRevision: draft.source_revision },
            select: { catalogRevision: true },
          });
          return result;
        }
        if (draft.status !== 'DRAFT') throw draftNotFound();
        if (draft.source_revision !== live.catalog_revision || revision <= live.catalog_revision) {
          throw new CanonicalApiException(
            409,
            'CATALOG_DRAFT_STALE',
            'Phiên bản nguồn của bản nháp không còn được sử dụng'
          );
        }
        if (!(await isCompleteDraft(tx, revision, draft.source_revision))) {
          throw new CanonicalApiException(
            409,
            'CATALOG_DRAFT_INCOMPLETE',
            'Bản nháp danh mục chưa đầy đủ hoặc không nhất quán'
          );
        }

        await tx.carrierCatalogPublication.create({
          data: { catalogRevision: revision, previousLiveRevision: live.catalog_revision },
        });
        await tx.carrierCatalogDraft.update({
          where: { catalogRevision: revision },
          data: { status: 'PUBLISHED' },
        });
        await tx.carrierCatalogLive.update({
          where: { id: LIVE_CATALOG_POINTER_ID },
          data: { catalogRevision: revision },
        });
        await tx.auditLog.create({
          data: {
            merchant_id: null,
            user_id: actor.userId,
            actor: actor.userId,
            action: 'PLATFORM_CARRIER_CATALOG_UPDATED',
            entity_type: 'CarrierCatalogRevision',
            entity_id: revision,
            old_value: { catalog_revision: live.catalog_revision },
            new_value: result,
            reason: auditCorrelationReason(correlationId),
          },
        });
        return result;
      },
      { isolationLevel: 'ReadCommitted' }
    );
  }
}
