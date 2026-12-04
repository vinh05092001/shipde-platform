import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { FindingCasePeriods } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorizeCaseActor } from './case-actor';
import {
  CASE_PERIOD_CASE_SELECT,
  PERIOD_SELECT,
  checkWindow,
  parsePeriod,
  periodsView,
  vnMonth,
  type PeriodCaseRow,
} from './case-periods';
import { FindingCasesService } from './finding-cases.service';

type Tx = Prisma.TransactionClient;
type LiveActor = Awaited<ReturnType<typeof authorizeCaseActor>>;

function isUniqueViolation(err: unknown) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/**
 * FEAT-CAS-04 A1: carry a finding case forward into a later settlement period and list the periods
 * it belongs to. Carry-forward is a case-period link, not a case state (BR-CAS-03, D1): it is
 * allowed in every case state and never reads or changes the case status.
 */
@Injectable()
export class CasePeriodsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(FindingCasesService) private readonly cases: FindingCasesService
  ) {}

  /**
   * D4: idempotent per case and period. A concurrent carry that loses the unique race is retried
   * once in a fresh snapshot, which then sees the winner's link; a second loss is a retryable 409.
   */
  async carry(actor: ActorContext, findingId: string, period: unknown) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await inScopeSnapshot(this.db, (tx) => this.carryIn(tx, actor, findingId, period));
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt >= 2)
          throw new CanonicalApiException(
            409,
            'CONFLICT',
            'Kỳ vừa được ghi nhận, hãy thử lại',
            true
          );
      }
    }
  }

  /** D6: read-only, with ordinary reads (no actor row locks) under the order read rule. */
  async list(actor: ActorContext, findingId: string): Promise<FindingCasePeriods> {
    return inScopeSnapshot(this.db, async (tx) => {
      const live = await authorizeCaseActor(tx, this.rbac, actor, false);
      const row = await this.caseOf(tx, live, findingId, false);
      return periodsView(row, await this.links(tx, live.actor.merchantId, row.id));
    });
  }

  private async carryIn(tx: Tx, actor: ActorContext, findingId: string, raw: unknown) {
    const live = await authorizeCaseActor(tx, this.rbac, actor, true);
    const period = parsePeriod(raw);
    const { merchantId, userId } = live.actor;
    const row = await this.caseOf(tx, live, findingId, true);
    checkWindow(period, vnMonth(row.opened_at), new Date());
    const existing = await tx.findingCasePeriod.findFirst({
      where: { case_id: row.id, merchant_id: merchantId, period },
      select: { period: true },
    });
    if (!existing) {
      await tx.findingCasePeriod.create({
        data: { merchant_id: merchantId, case_id: row.id, period, carried_by: userId },
        select: { period: true },
      });
      // D7: the audit row holds ids and the period only, never client text or a correlation id.
      await tx.auditLog.create({
        data: {
          merchant_id: merchantId,
          user_id: userId,
          actor: userId,
          action: 'finding_case.carried_forward',
          entity_type: 'finding_case',
          entity_id: row.id,
          new_value: { finding_id: row.discrepancy_id, period },
        },
      });
    }
    const links = await this.links(tx, merchantId, row.id);
    return { created: !existing, view: periodsView(row, links) };
  }

  /** D6: the case of a visible finding, under the same read and write rules as opening it. */
  private async caseOf(
    tx: Tx,
    live: LiveActor,
    findingId: string,
    write: boolean
  ): Promise<PeriodCaseRow> {
    const finding = await this.cases.visibleFinding(tx, live, findingId, write);
    const row = await tx.findingCase.findFirst({
      where: { discrepancy_id: finding.id, merchant_id: live.actor.merchantId },
      select: CASE_PERIOD_CASE_SELECT,
    });
    if (!row)
      throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
    return row;
  }

  /**
   * D5: a case holds at most one link per month between its origin and next month (D3); the cap
   * only bounds the read (600 months is fifty years).
   */
  private links(tx: Tx, merchantId: string, caseId: string) {
    return tx.findingCasePeriod.findMany({
      where: { case_id: caseId, merchant_id: merchantId },
      orderBy: { period: 'asc' },
      take: 600,
      select: PERIOD_SELECT,
    });
  }
}
