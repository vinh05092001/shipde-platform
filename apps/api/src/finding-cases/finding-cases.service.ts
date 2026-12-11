import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { FindingCase } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorizeCaseActor } from './case-actor';
import {
  CLOSED_STATES,
  MONEY_PERMISSION,
  type MoneyLevel,
  type MoneyLevels,
  RECORDABLE_LEVELS,
} from './case-money';
import {
  TRANSITION_PERMISSION,
  isManualEdge,
  isRecoveredClose,
  type CaseState,
} from './case-transitions';
import { CASE_SELECT, FINDING_SELECT, caseView, vnd, type FindingRow } from './case-view';

type Tx = Prisma.TransactionClient;
type LiveActor = Awaited<ReturnType<typeof authorizeCaseActor>>;

function findingNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy phát hiện');
}

function isUniqueViolation(err: unknown) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** FEAT-CAS-01 A1: open the one case of a finding (BR-CAS-01) and read it. */
@Injectable()
export class FindingCasesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D2: opening is idempotent per finding. A concurrent open that loses the unique race is retried
   * once in a fresh snapshot, which then sees the winner's case; a second loss is a retryable 409.
   */
  async open(actor: ActorContext, findingId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await inScopeSnapshot(this.db, (tx) => this.openIn(tx, actor, findingId));
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        if (attempt >= 2)
          throw new CanonicalApiException(409, 'CONFLICT', 'Hồ sơ vừa được mở, hãy thử lại', true);
      }
    }
  }

  /** D6: the case of a visible finding; a visible finding without a case is CASE_NOT_OPENED. */
  async read(actor: ActorContext, findingId: string): Promise<FindingCase> {
    return inScopeSnapshot(this.db, async (tx) => {
      const live = await authorizeCaseActor(tx, this.rbac, actor, false);
      const finding = await this.visibleFinding(tx, live, findingId, false);
      const row = await tx.findingCase.findFirst({
        where: { discrepancy_id: finding.id, merchant_id: live.actor.merchantId },
        select: CASE_SELECT,
      });
      if (!row)
        throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
      return caseView(row, finding);
    });
  }

  /**
   * FEAT-CAS-03 A1: move a case along one decided edge of the discrepancy-case machine (D2). Under
   * the write rule and actor row locks of the open, plus `claim:verify_submit` (D4). The case
   * already in `to` answers 200 and writes nothing (D5); a case no longer in `from` is 409
   * CASE_STATE_CHANGED; an edge outside the manual graph is 409 TRANSITION_NOT_ALLOWED. The update
   * is conditional on the read state, and a concurrent update aborts the RepeatableRead snapshot,
   * which inScopeSnapshot retries on fresh data, so two decisions never both apply (D6).
   */
  async transition(actor: ActorContext, findingId: string, from: CaseState, to: CaseState) {
    return inScopeSnapshot(this.db, async (tx) => {
      const live = await authorizeCaseActor(tx, this.rbac, actor, true);
      if (!live.permissions.has(TRANSITION_PERMISSION))
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền quyết định hồ sơ');
      const { merchantId, userId } = live.actor;
      const finding = await this.visibleFinding(tx, live, findingId, true);
      const row = await tx.findingCase.findFirst({
        where: { discrepancy_id: finding.id, merchant_id: merchantId },
        select: CASE_SELECT,
      });
      if (!row)
        throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
      // D17: RECOVERED_FULL closes only while the installments total exactly the accepted amount.
      const closing = isRecoveredClose(from, to);
      const unpaid =
        closing &&
        row.status === from &&
        (row.received_vnd === null || row.received_vnd !== row.accepted_vnd);
      if ((!isManualEdge(from, to) && !closing) || unpaid)
        throw new CanonicalApiException(
          409,
          'TRANSITION_NOT_ALLOWED',
          'Không thể chuyển hồ sơ giữa hai trạng thái này'
        );
      if (row.status === to) return caseView(row, finding);
      const claimed =
        row.status === from &&
        (await tx.findingCase.updateMany({
          where: { id: row.id, merchant_id: merchantId, status: from },
          data: { status: to },
        }));
      if (!claimed || claimed.count !== 1)
        throw new CanonicalApiException(409, 'CASE_STATE_CHANGED', 'Hồ sơ đã đổi trạng thái');
      // D8: ids and state names only; never client text or a correlation id.
      await tx.auditLog.create({
        data: {
          merchant_id: merchantId,
          user_id: userId,
          actor: userId,
          action: 'finding_case.transitioned',
          entity_type: 'finding_case',
          entity_id: row.id,
          old_value: { finding_id: finding.id, status: from },
          new_value: { finding_id: finding.id, status: to },
        },
      });
      return caseView({ ...row, status: to }, finding);
    });
  }

  /**
   * FEAT-CAS-02: record the verified and accepted levels of an open case; received_vnd needs
   * bank/payment evidence and is not written here (BR-BNK-04, D9). Each named level is set to its
   * own amount and no level is derived from another (BR-CAS-02). Under the write rule and locks of the open (D3); a closed case is 409 (D5); an unchanged request
   * writes nothing (D6). A concurrent update aborts the RepeatableRead snapshot, which
   * inScopeSnapshot retries on fresh data, so the audit row always holds the true previous value.
   */
  async recordMoney(actor: ActorContext, findingId: string, levels: MoneyLevels) {
    return inScopeSnapshot(this.db, async (tx) => {
      const live = await authorizeCaseActor(tx, this.rbac, actor, true, [MONEY_PERMISSION]);
      const { merchantId, userId } = live.actor;
      const finding = await this.visibleFinding(tx, live, findingId, true);
      const row = await tx.findingCase.findFirst({
        where: { discrepancy_id: finding.id, merchant_id: merchantId },
        select: CASE_SELECT,
      });
      if (!row)
        throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
      if (CLOSED_STATES.has(row.status))
        throw new CanonicalApiException(409, 'CASE_CLOSED', 'Hồ sơ đã đóng, không thể sửa số tiền');
      // FEAT-CAS-03 D16: installments were measured against the accepted amount, which then stays.
      if (
        row.received_vnd !== null &&
        levels.accepted_vnd !== undefined &&
        levels.accepted_vnd !== row.accepted_vnd
      )
        throw new CanonicalApiException(
          409,
          'RECOVERY_STARTED',
          'Đã ghi khoản thu hồi, không thể sửa số tiền hãng chấp nhận'
        );
      const changed = RECORDABLE_LEVELS.filter(
        (k) => levels[k] !== undefined && levels[k] !== row[k]
      );
      if (!changed.length) return caseView(row, finding);
      const data: Prisma.FindingCaseUncheckedUpdateInput = {};
      for (const k of changed) data[k] = levels[k];
      const updated = await tx.findingCase
        .update({
          where: { id: row.id, merchant_id: merchantId },
          data,
          select: CASE_SELECT,
        })
        .catch((err: unknown) => {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025')
            throw new CanonicalApiException(404, 'CASE_NOT_OPENED', 'Phát hiện này chưa có hồ sơ');
          throw err;
        });
      // D7: ids, level names and integer amounts only; never client text or a correlation id.
      const amounts = (from: Record<MoneyLevel, bigint | null>) =>
        Object.fromEntries(changed.map((k) => [k, from[k] === null ? null : Number(from[k])]));
      await tx.auditLog.create({
        data: {
          merchant_id: merchantId,
          user_id: userId,
          actor: userId,
          action: 'finding_case.money_recorded',
          entity_type: 'finding_case',
          entity_id: row.id,
          old_value: { finding_id: finding.id, ...amounts(row) },
          new_value: { finding_id: finding.id, ...amounts(updated) },
        },
      });
      return caseView(updated, finding);
    });
  }

  private async openIn(tx: Tx, actor: ActorContext, findingId: string) {
    const live = await authorizeCaseActor(tx, this.rbac, actor, true);
    const { merchantId, userId } = live.actor;
    const finding = await this.visibleFinding(tx, live, findingId, true);
    const existing = await tx.findingCase.findFirst({
      where: { discrepancy_id: finding.id, merchant_id: merchantId },
      select: CASE_SELECT,
    });
    if (existing) return { created: false, view: caseView(existing, finding) };
    vnd(finding.amount); // D5: refuse before writing an amount the API could not return exactly.
    const row = await tx.findingCase.create({
      data: {
        merchant_id: merchantId,
        discrepancy_id: finding.id,
        status: 'SUSPECTED',
        suspected_vnd: finding.amount,
        opened_by: userId,
      },
      select: CASE_SELECT,
    });
    // D7: the audit row holds ids and the state only, never client-supplied text.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'finding_case.opened',
        entity_type: 'finding_case',
        entity_id: row.id,
        new_value: { finding_id: finding.id, status: row.status },
      },
    });
    return { created: true, view: caseView(row, finding) };
  }

  /**
   * D6: the finding of the session shop, within the merged order read rule on its own branch and
   * warehouse. Opening is a write and also returns an existing case, so it needs both rules: the
   * read rule, and the write rule in which `search:tenant_wide` does not widen anything. A finding
   * that names neither origin opens only for a tenant-wide reader granted every branch and warehouse.
   * Foreign, missing, out-of-scope and malformed ids are the same 404.
   */
  async visibleFinding(
    tx: Tx,
    live: LiveActor,
    findingId: string,
    write: boolean
  ): Promise<FindingRow> {
    const merchant_id = live.actor.merchantId;
    const finding =
      isUuid(findingId) &&
      (await tx.discrepancy.findFirst({
        where: { id: findingId.toLowerCase(), merchant_id },
        select: FINDING_SELECT,
      }));
    if (!finding) return findingNotFound();
    const scopes = await orderScopes(tx, live.actor, live.permissions);
    const origin = await orderOrigin(tx, merchant_id, finding);
    // Opening also returns an existing case, so it needs the read rule as well as the write rule.
    if (!orderInScope(scopes, origin)) return findingNotFound();
    const all = scopes.branches.all && scopes.warehouses.all;
    if (write && !orderInScope({ ...scopes, tenantWide: all }, origin)) return findingNotFound();
    return finding;
  }
}
