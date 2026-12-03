import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, ShipmentCreateCommand } from '@prisma/client';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderOrigin } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  authorize,
  notFound,
  orderAccess,
  scopeForbidden,
} from '../shipment-drafts/shipment-draft-access';
import { draftKey } from '../shipment-drafts/shipment-draft-input';
import {
  CARRIER_CREATE_GATEWAY,
  normalizeCreate,
  normalizeLookup,
  withDeadline,
  type CarrierCreateGateway,
  type CarrierCreateRequest,
} from './carrier-create-gateway';
import { auditCommand, conflict, isUniqueViolation } from './shipment-create-audit';
import {
  accountForActor,
  activeAccount,
  createRefusal,
  createRequest,
  refuse,
} from './shipment-create-account';
import {
  commandView,
  createCommandInput,
  createResult,
  needsReconcile,
  reconcileStep,
  type CommandStatus,
} from './shipment-create-policy';

type Tx = Prisma.TransactionClient;
type Result = { status: CommandStatus; waybill_code: string | null; failure_code: string | null };
type Claim = { command: ShipmentCreateCommand; request?: CarrierCreateRequest };
const UNKNOWN: Result = {
  status: 'CREATE_OUTCOME_UNKNOWN',
  waybill_code: null,
  failure_code: null,
};

/**
 * FEAT-SHP-02 create command. Each step that reads or writes state is one repeatable-read
 * snapshot; carrier calls run between snapshots, never inside one, so a snapshot retry can never
 * repeat a carrier call. Every carrier call is preceded by a committed claim (D3).
 */
@Injectable()
export class ShipmentCreateService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: CapabilityRegistry,
    @Inject(CARRIER_CREATE_GATEWAY) private readonly gateway: CarrierCreateGateway
  ) {}

  async create(actor: ActorContext, draftId: string, body: unknown, key: unknown, cid: string) {
    const idempotency_key = draftKey(key);
    const input = createCommandInput(body);
    const draft_id = isUuid(draftId) ? draftId.toLowerCase() : null;
    const request_hash = createHash('sha256')
      .update(JSON.stringify({ draft_id, ...input }))
      .digest('hex');
    let claim: Claim | undefined;
    for (let attempt = 1; !claim; attempt++) {
      try {
        claim = await inScopeSnapshot(this.db, (tx) =>
          this.claim(tx, actor, draft_id, input, idempotency_key, request_hash, cid)
        );
      } catch (error) {
        // A concurrent create with this key or for this draft committed after the snapshot began:
        // run once more, so the new snapshot replays it or reports it.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2)
          conflict('SHIPMENT_CREATE_EXISTS', 'Bản nháp đã được gửi tạo vận đơn', 'RELOAD_DRAFT');
      }
    }
    let command = claim.command;
    if (claim.request) command = await this.attempt(command, claim.request, cid);
    else if (needsReconcile(command, Date.now())) command = await this.reconcile(command, cid);
    return { data: commandView(command), meta: { correlation_id: cid } };
  }

  /**
   * Permission, write scope on the order, then the key (a replay is authorised like a first
   * create), then the draft's state and version, the account and the capability. Only then the
   * draft moves DRAFT -> CREATING and the command row is written, in the same snapshot.
   */
  private async claim(
    tx: Tx,
    actor: ActorContext,
    draft_id: string | null,
    input: ReturnType<typeof createCommandInput>,
    idempotency_key: string,
    request_hash: string,
    cid: string
  ): Promise<Claim> {
    const merchant_id = actor.merchantId;
    const scopes = await authorize(this.rbac, tx, actor);
    const draft = draft_id
      ? await tx.shipmentDraft.findFirst({
          where: { id: draft_id, merchant_id },
          include: { order: { select: { branch_id: true, warehouse_id: true } } },
        })
      : null;
    const access = draft ? await orderAccess(tx, merchant_id, scopes, draft.order) : 'none';
    if (!draft || access === 'none') notFound();
    if (access !== 'write') scopeForbidden();
    const prior = await tx.shipmentCreateCommand.findFirst({
      where: { merchant_id, idempotency_key },
    });
    if (prior && prior.request_hash !== request_hash)
      conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho yêu cầu khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    // The hash covers draft_id, so a replayed command belongs to the draft just authorised.
    if (prior) return { command: prior };
    const booked = await tx.shipmentCreateCommand.findFirst({
      where: { merchant_id, draft_id: draft.id },
      select: { id: true },
    });
    if (booked || draft.status !== 'DRAFT')
      conflict('SHIPMENT_CREATE_EXISTS', 'Bản nháp đã được gửi tạo vận đơn', 'OPEN_SHIPMENT');
    if (draft.version !== input.version)
      conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', 'RELOAD_DRAFT', {
        current_version: draft.version,
      });
    const origin = await orderOrigin(tx, merchant_id, draft.order);
    const account = await accountForActor(tx, actor, input.carrier_account_id, origin.warehouse_id);
    const refusal = await createRefusal(tx, this.registry, this.gateway, merchant_id, account);
    if (refusal) refuse(refusal);
    // The claim: only the draft still at the booked version and in DRAFT moves (one winner).
    const moved = await tx.shipmentDraft.updateMany({
      where: { id: draft.id, merchant_id, version: input.version, status: 'DRAFT' },
      data: { status: 'CREATING', updated_by: actor.userId, updated_at: new Date() },
    });
    if (moved.count !== 1)
      conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', 'RELOAD_DRAFT');
    const command = await tx.shipmentCreateCommand.create({
      data: {
        id: randomUUID(),
        merchant_id,
        draft_id: draft.id,
        draft_version: input.version,
        carrier_account_id: account.id,
        idempotency_key,
        request_hash,
        status: 'CREATING',
        created_by: actor.userId,
      },
    });
    await auditCommand(tx, merchant_id, actor.userId, 'SHIPMENT_CREATE_REQUESTED', command, cid, {
      draft_version: input.version,
      carrier_account_id: account.id,
    });
    return { command, request: await createRequest(tx, command, account) };
  }

  /** One carrier create call for a claimed attempt, then its outcome is recorded. */
  private async attempt(
    command: ShipmentCreateCommand,
    request: CarrierCreateRequest,
    cid: string
  ) {
    const outcome = await withDeadline(() => this.gateway.create(request), normalizeCreate, {
      kind: 'OUTCOME_UNKNOWN',
    } as const);
    return this.settle(command, createResult(outcome), false, cid);
  }

  /**
   * Reconcile before retry (BR-IDEM-02): look the attempt up by client reference and follow the
   * decision table. A new create call is sent only after a verified NOT_FOUND past the window, under
   * a fresh claim that bumps the attempt, so concurrent replays cannot both send it.
   */
  private async reconcile(command: ShipmentCreateCommand, cid: string) {
    const account = await inScopeSnapshot(this.db, (tx) =>
      activeAccount(tx, command.merchant_id, command.carrier_account_id)
    );
    const lookup =
      account && this.gateway.supportsLookup(account.carrier_code)
        ? await withDeadline(
            () =>
              this.gateway.lookup(
                Object.freeze({
                  merchant_id: command.merchant_id,
                  carrier_account_id: account.id,
                  carrier_code: account.carrier_code,
                  environment: account.environment,
                  client_reference: commandView(command).client_reference,
                })
              ),
            normalizeLookup,
            { kind: 'UNKNOWN' } as const
          )
        : null;
    const step = reconcileStep(lookup, command.attempt, command.claimed_at, Date.now());
    if (step.step === 'CREATED')
      return this.settle(
        command,
        { status: 'CREATED', waybill_code: step.waybill_code, failure_code: null },
        false,
        cid
      );
    if (step.step !== 'RETRY') return this.settle(command, UNKNOWN, step.step === 'MANUAL', cid);
    const retry = await inScopeSnapshot(this.db, (tx) => this.reclaim(tx, command, cid));
    if (!retry) return this.read(command);
    if (!retry.request) return this.settle(retry.command, UNKNOWN, true, cid);
    return this.attempt(retry.command, retry.request, cid);
  }

  /** Claims the next attempt of an unknown command; null when another request claimed it first. */
  private async reclaim(tx: Tx, command: ShipmentCreateCommand, cid: string) {
    const { id, merchant_id } = command;
    const moved = await tx.shipmentCreateCommand.updateMany({
      where: { ...this.open(command), status: { in: ['CREATING', 'CREATE_OUTCOME_UNKNOWN'] } },
      data: {
        status: 'CREATING',
        attempt: command.attempt + 1,
        claimed_at: new Date(),
        updated_at: new Date(),
      },
    });
    if (moved.count !== 1) return null;
    await tx.shipmentDraft.updateMany({
      where: { id: command.draft_id, merchant_id },
      data: { status: 'CREATING' },
    });
    const next = await tx.shipmentCreateCommand.findFirstOrThrow({ where: { id, merchant_id } });
    await auditCommand(tx, merchant_id, null, 'SHIPMENT_CREATE_RETRY', next, cid, {});
    // The account must still be able to create; otherwise the lineage stops for a person.
    const account = await activeAccount(tx, merchant_id, command.carrier_account_id);
    const usable =
      account && !(await createRefusal(tx, this.registry, this.gateway, merchant_id, account));
    return { command: next, request: usable ? await createRequest(tx, next, account) : undefined };
  }

  /**
   * Records an outcome for the attempt this request holds: a conditional update on the attempt, so a
   * late answer for a superseded attempt changes nothing. The draft status mirrors the command.
   */
  private settle(command: ShipmentCreateCommand, result: Result, manual: boolean, cid: string) {
    if (command.status === result.status && !manual) return this.read(command);
    return inScopeSnapshot(this.db, async (tx) => {
      const moved = await tx.shipmentCreateCommand.updateMany({
        where: { ...this.open(command), status: { in: ['CREATING', 'CREATE_OUTCOME_UNKNOWN'] } },
        data: { ...result, manual_reconciliation: manual, updated_at: new Date() },
      });
      const now = await this.find(tx, command);
      if (moved.count === 1) {
        await tx.shipmentDraft.updateMany({
          where: { id: command.draft_id, merchant_id: command.merchant_id },
          data: { status: result.status },
        });
        await auditCommand(tx, command.merchant_id, null, 'SHIPMENT_CREATE_OUTCOME', now, cid, {
          status: result.status,
          failure_code: result.failure_code,
          manual_reconciliation: manual,
        });
      }
      return now;
    });
  }

  private open(command: ShipmentCreateCommand) {
    return {
      id: command.id,
      merchant_id: command.merchant_id,
      attempt: command.attempt,
      manual_reconciliation: false,
    };
  }

  private find(tx: Tx, command: ShipmentCreateCommand) {
    return tx.shipmentCreateCommand.findFirstOrThrow({
      where: { id: command.id, merchant_id: command.merchant_id },
    });
  }

  private read(command: ShipmentCreateCommand) {
    return inScopeSnapshot(this.db, (tx) => this.find(tx, command));
  }
}
