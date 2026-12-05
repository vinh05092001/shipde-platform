import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  ReturnIssueCaseDetail,
  ReturnIssueCaseDiscrepancy,
  ReturnIssueCaseEvidence,
  ReturnIssueLookup,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorizeReturn } from './return-issue-access';
import { evidenceScopeWhere } from './return-issue-evidence';
import type { ReturnIssueType } from './return-issue-input';
import { lookupReturnForIssue } from './return-issue-lookup';

const caseInclude = {
  discrepancy: {
    select: { id: true, type: true, status: true, amount: true, resolved_at: true },
  },
} satisfies Prisma.ReturnIssueCaseInclude;
type CaseWithDiscrepancy = Prisma.ReturnIssueCaseGetPayload<{ include: typeof caseInclude }>;

/** Only what a reviewer of the evidence needs: never the file name, storage key or uploader (D9). */
const evidenceSelect = {
  id: true,
  mime_type: true,
  file_size: true,
  checksum_sha256: true,
  status: true,
  created_at: true,
} satisfies Prisma.AttachmentSelect;

export function issueCaseNotFound(): CanonicalApiException {
  return new CanonicalApiException(404, 'ISSUE_CASE_NOT_FOUND', 'Không tìm thấy sự cố hàng hoàn.');
}

function formatDiscrepancy(row: CaseWithDiscrepancy['discrepancy']): ReturnIssueCaseDiscrepancy {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    // Integer VND; a return issue discrepancy stays 0 until a claim values it.
    amount: Number(row.amount),
    resolved_at: row.resolved_at?.toISOString() ?? null,
  };
}

/**
 * FEAT-RET-06 A2: list and show a return's issue cases with their discrepancy and evidence. Reads
 * run the same permission, return and exact-row scope checks as the open command (D8) and write
 * nothing (D10). Evidence passes BR-COM06-05 for the reading actor (D9).
 */
@Injectable()
export class ReturnIssueReadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** B2 (D18): the return of one waybill, so the issue step can load its cases. */
  lookup(actor: ActorContext, query: unknown): Promise<ReturnIssueLookup> {
    return lookupReturnForIssue(this.prisma, this.rbac, actor, query);
  }

  async list(actor: ActorContext, returnId: string): Promise<ReturnIssueCaseDetail[]> {
    const access = await authorizeReturn(this.prisma, this.rbac, actor, returnId);
    const rows = await this.prisma.returnIssueCase.findMany({
      where: {
        merchant_id: actor.merchantId,
        return_record_id: access.returnId,
        discrepancy: { merchant_id: actor.merchantId },
      },
      include: caseInclude,
      orderBy: [{ opened_at: 'asc' }, { id: 'asc' }],
    });
    return this.withEvidence(actor, rows, access.scopes);
  }

  async get(actor: ActorContext, returnId: string, caseId: string): Promise<ReturnIssueCaseDetail> {
    const access = await authorizeReturn(this.prisma, this.rbac, actor, returnId);
    if (!isUuid(caseId)) throw issueCaseNotFound();
    const row = await this.prisma.returnIssueCase.findFirst({
      where: {
        id: caseId,
        merchant_id: actor.merchantId,
        return_record_id: access.returnId,
        discrepancy: { merchant_id: actor.merchantId },
      },
      include: caseInclude,
    });
    if (!row) throw issueCaseNotFound();
    const [detail] = await this.withEvidence(actor, [row], access.scopes);
    return detail;
  }

  /**
   * One attachment query for all cases: only the snapshot ids inside the actor's warehouse and
   * branch grants, kept in stored order. A snapshot id whose attachment row is gone is omitted.
   */
  private async withEvidence(
    actor: ActorContext,
    rows: CaseWithDiscrepancy[],
    scopes: { warehouseScopes: string[]; storeScopes: string[] }
  ): Promise<ReturnIssueCaseDetail[]> {
    const merchantId = actor.merchantId;
    const ids = [...new Set(rows.flatMap((row) => row.evidence_attachment_ids))];
    const scope = ids.length
      ? await evidenceScopeWhere(
          this.prisma,
          merchantId,
          scopes.warehouseScopes,
          scopes.storeScopes
        )
      : [];
    const attachments = ids.length
      ? await this.prisma.attachment.findMany({
          where: { merchant_id: merchantId, entity_type: 'RETURN', id: { in: ids }, AND: scope },
          select: evidenceSelect,
        })
      : [];
    const byId = new Map(attachments.map((row) => [row.id, row]));
    return rows.map((row) => ({
      id: row.id,
      return_id: row.return_record_id,
      issue_type: row.issue_type as ReturnIssueType,
      waybill: row.waybill,
      opened_by: row.opened_by,
      opened_at: row.opened_at.toISOString(),
      discrepancy: formatDiscrepancy(row.discrepancy),
      evidence: row.evidence_attachment_ids.flatMap((id): ReturnIssueCaseEvidence[] => {
        const file = byId.get(id);
        if (!file) return [];
        return [
          {
            id: file.id,
            mime_type: file.mime_type,
            file_size: Number(file.file_size),
            checksum_sha256: file.checksum_sha256,
            status: file.status,
            uploaded_at: file.created_at.toISOString(),
          },
        ];
      }),
    }));
  }
}
