import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { FindingCaseRecoveries } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { lockMerchantWarehouses } from '../warehouses/warehouse-canonical';
import { authorizeCaseActor } from './case-actor';
import {
  type EvidenceLine,
  nextRecovery,
  RECOVERY_PERMISSION,
  RECOVERY_SELECT,
  type RecoveryInput,
  recoveryView,
} from './case-recoveries';
import { TRANSITION_PERMISSION } from './case-transitions';
import { CASE_SELECT, caseView, type CaseRow, type FindingRow } from './case-view';
import { FindingCasesService } from './finding-cases.service';

type Tx = Prisma.TransactionClient;
type LiveActor = Awaited<ReturnType<typeof authorizeCaseActor>>;

const PAGE_SIZE = 500;

function lineNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy', false, undefined, [
    { field: 'bank_line_id', code: 'NOT_FOUND', message: 'Không tìm thấy' },
  ]);
}

/**
 * FEAT-CAS-03 A2: recovery installments of an accepted case, each proven by an inbound bank line
 * (BR-BNK-04). The recorded totals, never a bare decision, move the case to PARTIALLY_RECOVERED or
 * RECOVERED_FULL and set received_vnd (D16).
 */
@Injectable()
export class CaseRecoveriesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(FindingCasesService) private readonly cases: FindingCasesService
  ) {}

  /** D18: read-only, with ordinary reads under the order read rule. */
  async list(actor: ActorContext, findingId: string): Promise<FindingCaseRecoveries> {
    return inScopeSnapshot(this.db, async (tx) => {
      const live = await authorizeCaseActor(tx, this.rbac, actor, false);
      const { finding, row } = await this.caseOf(tx, live, findingId, false);
      return this.view(tx, live.actor.merchantId, row, finding);
    });
  }

  /**
   * D19: Read Committed with row locks in a fixed order (actor rows, the bank line, the case), and
   * every total read after them, so each statement sees what concurrent installments and FEAT-BNK-03
   * allocations committed while this request waited. The same line and amount is a replay (200).
   */
  async record(actor: ActorContext, findingId: string, input: RecoveryInput) {
    try {
      // The extended client applies the tenant RLS policy to the order reads of the scope rule.
      return (await this.db.extended.$transaction(
        (tx: Tx) => this.recordIn(tx, actor, findingId, input),
        { isolationLevel: 'ReadCommitted' }
      )) as Awaited<ReturnType<CaseRecoveriesService['recordIn']>>;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Khoản thu vừa được ghi, hãy thử lại',
          true
        );
      throw err;
    }
  }

  private async recordIn(tx: Tx, actor: ActorContext, findingId: string, input: RecoveryInput) {
    const live = await authorizeCaseActor(tx, this.rbac, actor, true, [
      TRANSITION_PERMISSION,
      RECOVERY_PERMISSION,
    ]);
    const { merchantId, userId } = live.actor;
    // Warehouse grants and the finding can each name a warehouse by code. Under Read Committed,
    // hold the warehouse writers' lock across both resolutions for actors subject to scope.
    if (live.actor.role !== 'OWNER' || live.actor.customRoleId)
      await lockMerchantWarehouses(tx, merchantId);
    const { finding, row: seen } = await this.caseOf(tx, live, findingId, true);
    // D19: the line first (the FEAT-BNK-03 allocation write takes the same lock), then the case.
    const [line] = await tx.$queryRaw<EvidenceLine[]>`
      SELECT l.amount_vnd, l.posted_at, l.direction, l.status, l.is_duplicate,
             i.status AS import_status
      FROM bank_statement_import_lines l
      JOIN bank_statement_imports i ON i.id = l.import_id AND i.merchant_id = l.merchant_id
      WHERE l.id = ${input.bank_line_id}::uuid AND l.merchant_id = ${merchantId}::uuid
      FOR UPDATE OF l`;
    if (!line) return lineNotFound();
    await tx.$queryRaw`
      SELECT id FROM finding_cases
      WHERE id = ${seen.id}::uuid AND merchant_id = ${merchantId}::uuid
      FOR UPDATE`;
    const row = await tx.findingCase.findFirst({
      where: { id: seen.id, merchant_id: merchantId },
      select: CASE_SELECT,
    });
    if (!row)
      throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
    const same = await tx.findingCaseRecovery.findFirst({
      where: { case_id: row.id, merchant_id: merchantId, bank_line_id: input.bank_line_id },
      select: { amount_vnd: true },
    });
    if (same) {
      if (same.amount_vnd !== input.amount_vnd)
        throw new CanonicalApiException(
          409,
          'RECOVERY_EXISTS',
          'Giao dịch này đã được ghi cho hồ sơ với số tiền khác',
          false
        );
      return { created: false, view: await this.view(tx, merchantId, row, finding) };
    }
    const lineWhere = { merchant_id: merchantId, bank_line_id: input.bank_line_id };
    const allocated = await tx.bankAllocation.aggregate({
      where: lineWhere,
      _sum: { amount_vnd: true },
    });
    const onLine = await tx.findingCaseRecovery.aggregate({
      where: lineWhere,
      _sum: { amount_vnd: true },
    });
    const onCase = await tx.findingCaseRecovery.aggregate({
      where: { merchant_id: merchantId, case_id: row.id },
      _sum: { amount_vnd: true },
    });
    const next = nextRecovery(
      row.status,
      row.accepted_vnd,
      line,
      {
        lineSpent: (allocated._sum.amount_vnd ?? 0n) + (onLine._sum.amount_vnd ?? 0n),
        caseRecovered: onCase._sum.amount_vnd ?? 0n,
      },
      input.amount_vnd
    );
    const created = await tx.findingCaseRecovery.create({
      data: {
        merchant_id: merchantId,
        case_id: row.id,
        bank_line_id: input.bank_line_id,
        amount_vnd: input.amount_vnd,
        received_at: line.posted_at as Date,
        recorded_by: userId,
      },
      select: { id: true },
    });
    const updated = await tx.findingCase.update({
      where: { id: row.id, merchant_id: merchantId },
      data: { status: next.status, received_vnd: next.received },
      select: CASE_SELECT,
    });
    // D21: ids, the amount, the total and states only; no transaction id, reference or counterparty.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'finding_case.recovery_recorded',
        entity_type: 'finding_case',
        entity_id: row.id,
        old_value: {
          finding_id: finding.id,
          status: row.status,
          received_vnd: row.received_vnd === null ? null : Number(row.received_vnd),
        },
        new_value: {
          finding_id: finding.id,
          status: next.status,
          received_vnd: Number(next.received),
          recovery_id: created.id,
          bank_line_id: input.bank_line_id,
          amount_vnd: Number(input.amount_vnd),
        },
      },
    });
    return { created: true, view: await this.view(tx, merchantId, updated, finding) };
  }

  /** D18: the case of a visible finding, under the same read and write rules as opening it. */
  private async caseOf(tx: Tx, live: LiveActor, findingId: string, write: boolean) {
    const finding = await this.cases.visibleFinding(tx, live, findingId, write);
    const row = await tx.findingCase.findFirst({
      where: { discrepancy_id: finding.id, merchant_id: live.actor.merchantId },
      select: CASE_SELECT,
    });
    if (!row)
      throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
    return { finding, row };
  }

  /** GET holds one snapshot across pages. POST and replay hold the case lock through the last page. */
  private async view(
    tx: Tx,
    merchantId: string,
    row: CaseRow,
    finding: FindingRow
  ): Promise<FindingCaseRecoveries> {
    const recoveries: FindingCaseRecoveries['recoveries'] = [];
    let cursor: { id: string } | undefined;
    for (;;) {
      const page = await tx.findingCaseRecovery.findMany({
        where: { case_id: row.id, merchant_id: merchantId },
        orderBy: [{ received_at: 'asc' }, { recorded_at: 'asc' }, { id: 'asc' }],
        take: PAGE_SIZE,
        ...(cursor && { cursor, skip: 1 }),
        select: RECOVERY_SELECT,
      });
      recoveries.push(...page.map(recoveryView));
      if (page.length < PAGE_SIZE) break;
      cursor = { id: page[page.length - 1].id };
    }
    return { case: caseView(row, finding), recoveries };
  }
}
