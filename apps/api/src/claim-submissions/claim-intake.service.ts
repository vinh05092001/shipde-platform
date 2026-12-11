import { Inject, Injectable } from '@nestjs/common';
import type { CarrierCodeEnum, Prisma } from '@prisma/client';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { requireCapability } from '../auth/capability-gate';
import { deadlineView } from '../claim-deadlines/claim-deadline';
import { readDeadlineChoice } from '../claim-deadlines/claim-deadline-resolution';
import { inScopeSnapshot, orderOrigin, orderScopes, type OrderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { EVENT_ORDER } from '../tracking/tracking-view';
import {
  FINANCIAL_FINDINGS,
  badIntake,
  intakeEligible,
  intakeHash,
  type IntakeInput,
} from './claim-intake-input';
import { SUBMIT_PERMISSION, writable } from './claim-submissions.service';

type Tx = Prisma.TransactionClient;
const RESPONSE = {
  id: true,
  shipment_id: true,
  claim_type: true,
  requested_amount: true,
  deadline_at: true,
  status: true,
  intake_hash: true,
} satisfies Prisma.ClaimSelect;
type ClaimRow = Prisma.ClaimGetPayload<{ select: typeof RESPONSE }>;
type NamedLocation = { warehouse_id: string | null; branch_id: string | null };

function fail(status: number, code: string, message: string, retryable = false): never {
  throw new CanonicalApiException(status, code, message, retryable);
}
const missing = () =>
  fail(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn hoặc hồ sơ liên quan');
const duplicate = () => fail(409, 'CLAIM_ALREADY_OPEN', 'Vận đơn đã có hồ sơ mở cùng loại');
function view(row: ClaimRow, carrier_code: CarrierCodeEnum, replayed: boolean) {
  return {
    data: {
      id: row.id,
      shipment_id: row.shipment_id,
      claim_type: row.claim_type as IntakeInput['claim_type'],
      status: row.status,
      carrier_code,
      requested_amount_vnd: Number(row.requested_amount),
      deadline_at: row.deadline_at?.toISOString() ?? null,
    },
    replayed,
  };
}

async function checkNamedScope(tx: Tx, merchant: string, scopes: OrderScopes, row: NamedLocation) {
  if (
    (row.warehouse_id || row.branch_id) &&
    !writable(scopes, await orderOrigin(tx, merchant, row))
  )
    missing();
}

async function evidenceFor(
  tx: Tx,
  merchant_id: string,
  scopes: OrderScopes,
  input: IntakeInput,
  returned: boolean
) {
  const { shipment_id, claim_type, discrepancy_id } = input;
  if (claim_type === 'COD' || claim_type === 'FEE') {
    const finding = await tx.discrepancy.findFirst({
      where: { id: discrepancy_id as string, merchant_id, shipment_id },
      select: { id: true, type: true, status: true, branch_id: true, warehouse_id: true },
    });
    if (!finding) return missing();
    await checkNamedScope(tx, merchant_id, scopes, finding);
    return {
      financialFinding:
        (FINANCIAL_FINDINGS[claim_type] as readonly string[]).includes(finding.type) &&
        ['OPEN', 'CONFIRMED', 'DISPUTED'].includes(finding.status),
      returnIssue: null,
      findingId: finding.id,
    };
  }
  if (!returned && discrepancy_id) badIntake('discrepancy_id', 'NOT_ALLOWED');
  if (!returned) return { financialFinding: false, returnIssue: null, findingId: null };
  const issue = await tx.returnIssueCase.findFirst({
    where: {
      merchant_id,
      issue_type: claim_type === 'LOST' ? 'MISSING_ITEM' : 'DAMAGED',
      ...(discrepancy_id && { discrepancy_id }),
      return_record: { merchant_id, shipment_id, received_at: { not: null } },
      discrepancy: {
        merchant_id,
        shipment_id,
        type: 'R1_RETURN_GOODS',
        status: { in: ['OPEN', 'CONFIRMED', 'DISPUTED'] },
      },
    },
    select: {
      issue_type: true,
      discrepancy_id: true,
      discrepancy: { select: { branch_id: true, warehouse_id: true } },
      return_record: { select: { return_warehouse_id: true } },
    },
  });
  if (!issue && discrepancy_id) return missing();
  if (issue) {
    await checkNamedScope(tx, merchant_id, scopes, issue.discrepancy);
    await checkNamedScope(tx, merchant_id, scopes, {
      branch_id: null,
      warehouse_id: issue.return_record.return_warehouse_id,
    });
  }
  return {
    financialFinding: false,
    returnIssue: issue?.issue_type ?? null,
    findingId: issue?.discrepancy_id ?? null,
  };
}

@Injectable()
export class ClaimIntakeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async create(actor: ActorContext, input: IntakeInput, correlationId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await inScopeSnapshot(this.db, (tx) => this.run(tx, actor, input, correlationId));
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error;
        // A concurrent committed claim took the merchant key or the open slot. Re-read both.
        if (attempt === 2) fail(409, 'CONFLICT', 'Vui lòng thử lại yêu cầu mở hồ sơ', true);
      }
    }
  }

  private async run(tx: Tx, actor: ActorContext, input: IntakeInput, correlationId: string) {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, [
      SUBMIT_PERMISSION,
    ]);
    const merchant_id = actor.merchantId;
    await requireCapability(tx, merchant_id, 'CLAIMS');
    const shipment = await tx.shipment.findFirst({
      where: { id: input.shipment_id, merchant_id, order: { merchant_id } },
      select: {
        id: true,
        current_status: true,
        carrier_code: true,
        branch_id: true,
        warehouse_id: true,
        order: { select: { item_value: true } },
        create_command: { select: { merchant_id: true, draft_id: true, draft_version: true } },
        waybill_link: { select: { merchant_id: true, draft_id: true, draft_version: true } },
      },
    });
    if (!shipment) return missing();
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    if (!writable(scopes, await orderOrigin(tx, merchant_id, shipment))) return missing();

    const hash = intakeHash(input);
    const prior = await tx.claim.findUnique({
      where: { merchant_id_intake_key: { merchant_id, intake_key: input.key } },
      select: { ...RESPONSE, branch_id: true, warehouse_id: true },
    });
    if (prior) {
      if (prior.shipment_id !== shipment.id || prior.intake_hash !== hash)
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key đã được dùng cho yêu cầu khác');
      await checkNamedScope(tx, merchant_id, scopes, prior);
      return view(prior, shipment.carrier_code, true);
    }
    const open = await tx.claim.findFirst({
      where: {
        merchant_id,
        shipment_id: shipment.id,
        claim_type: input.claim_type,
        status: { not: 'CLOSED' },
      },
      select: { id: true },
    });
    if (open) duplicate();

    const latest = await tx.shipmentEvent.findFirst({
      where: { shipment_id: shipment.id, shipment: { merchant_id } },
      orderBy: EVENT_ORDER,
      select: { normalized_status: true },
    });
    const tracked = latest?.normalized_status ?? shipment.current_status;
    const evidence = await evidenceFor(tx, merchant_id, scopes, input, tracked === 'RETURNED');
    if (
      !intakeEligible(
        input.claim_type,
        shipment.current_status,
        tracked,
        evidence.financialFinding,
        evidence.returnIssue
      )
    )
      fail(
        409,
        'CLAIM_SHIPMENT_INELIGIBLE',
        'Trạng thái vận đơn hoặc dữ liệu sự cố chưa phù hợp với loại khiếu nại'
      );

    const requested_amount = BigInt(input.requested_amount_vnd);
    if (input.claim_type === 'LOST' || input.claim_type === 'DAMAGED') {
      const booked = [shipment.create_command, shipment.waybill_link].find(
        (candidate) => candidate?.merchant_id === merchant_id
      );
      const saved = booked
        ? await tx.shipmentDraftVersion.findFirst({
            where: { merchant_id, draft_id: booked.draft_id, version: booked.draft_version },
            select: { declared_value_vnd: true },
          })
        : null;
      const declared = saved?.declared_value_vnd ?? shipment.order.item_value;
      if (declared !== null && declared > 0n && requested_amount > declared)
        badIntake('requested_amount_vnd', 'ABOVE_DECLARED_VALUE');
    }

    const choice = await readDeadlineChoice(
      tx,
      merchant_id,
      shipment.id,
      shipment.carrier_code,
      input.claim_type
    );
    if (choice.kind === 'AMBIGUOUS')
      fail(409, 'CONFLICT', 'Có nhiều chính sách khiếu nại cùng áp dụng');
    const deadline =
      choice.kind === 'ONE'
        ? {
            deadline_at: new Date(
              deadlineView(
                {
                  carrier_code: shipment.carrier_code,
                  claim_category: input.claim_type,
                  trigger_event: choice.policy.trigger_event,
                  trigger_occurred_at: choice.trigger.at,
                },
                choice.policy
              ).deadline_at
            ),
            deadline_policy_version_id: choice.policy.id,
            deadline_trigger_event: choice.policy.trigger_event,
            deadline_trigger_at: choice.trigger.at,
          }
        : { deadline_at: null };
    const claim = await tx.claim.create({
      data: {
        merchant_id,
        shipment_id: shipment.id,
        claim_type: input.claim_type,
        status: 'DRAFT',
        branch_id: shipment.branch_id,
        warehouse_id: shipment.warehouse_id,
        discrepancy_id: evidence.findingId,
        requested_amount,
        intake_key: input.key,
        intake_hash: hash,
        intake_note: input.note,
        ...deadline,
      },
      select: RESPONSE,
    });
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'CLAIM_CREATED',
        entity_type: 'claim',
        entity_id: claim.id,
        new_value: {
          shipment_id: shipment.id,
          claim_type: input.claim_type,
          status: 'DRAFT',
          deadline_at: claim.deadline_at?.toISOString() ?? null,
          correlation_id: auditCorrelationId(correlationId),
        },
      },
    });
    return view(claim, shipment.carrier_code, false);
  }
}
