import { Inject, Injectable } from '@nestjs/common';
import type { ReturnDirectEvidence } from '@shipde/contracts';
import { auditCorrelationId, auditCorrelationReason } from '../audit/audit-correlation';
import { inScopeSnapshot } from '../orders/order-scope';
import { assertLiveSession } from '../tracking/tracking-actor';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { auditUnavailable } from '../raw-imports/raw-import-integrity';
import { authorizeReturn } from '../return-issues/return-issue-access';
import { evidenceScopeWhere } from '../return-issues/return-issue-evidence';
import { formatEvidence } from './return-evidence.service';

/**
 * FEAT-RET-04 A2: list a return's direct evidence. The same permission, return and exact-row
 * scope checks as capture (D8), then only evidence whose attachment passes BR-COM06-05 for the
 * reader (D9). One access audit row is written before any evidence leaves (D10).
 */
@Injectable()
export class ReturnEvidenceReadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(
    actor: ActorContext,
    returnId: string,
    correlationId: string
  ): Promise<ReturnDirectEvidence[]> {
    return inScopeSnapshot(
      this.prisma,
      async (tx) => {
        const merchantId = actor.merchantId;
        await assertLiveSession(tx, actor);
        const access = await authorizeReturn(tx, this.rbac, actor, returnId, {
          readSnapshot: true,
        });
        const scope = await evidenceScopeWhere(
          tx,
          merchantId,
          access.scopes.warehouseScopes,
          access.scopes.storeScopes
        );
        // Evidence rows carry no file name or storage key; the attachment is only a filter here.
        const rows = await tx.returnDirectEvidence.findMany({
          where: {
            merchant_id: merchantId,
            return_record_id: access.returnId,
            attachment: { is: { merchant_id: merchantId, status: { not: 'DELETED' }, AND: scope } },
          },
          orderBy: [{ server_captured_at: 'asc' }, { id: 'asc' }],
        });
        const items = rows.map(formatEvidence);
        try {
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: actor.userId,
              actor: actor.userId,
              action: 'RETURN_EVIDENCE_VIEWED',
              entity_type: 'RETURN',
              entity_id: access.returnId,
              new_value: {
                evidence_ids: items.map((item) => item.id),
                count: items.length,
                correlation_id: auditCorrelationId(correlationId),
              },
              reason: auditCorrelationReason(correlationId) ?? 'Viewed return direct evidence',
            },
          });
        } catch {
          // Restricted evidence: nothing leaves unless its access audit row was written (D10).
          throw auditUnavailable();
        }
        return items;
      },
      auditUnavailable
    );
  }
}
