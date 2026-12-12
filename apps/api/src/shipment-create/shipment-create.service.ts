import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, ShipmentCreateCommand } from '@prisma/client';
import {
  CARRIER_ADDRESS_READER,
  type CarrierAddressReader,
} from '../carrier-address-mapping/carrier-address-gate';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { selectedQuoteValid } from '../quote-snapshots/draft-quote-input';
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
  withDeadline,
  type CarrierCreateGateway,
  type CarrierCreateRequest,
} from './carrier-create-gateway';
import { addressNotMapped, recipientAddress } from './shipment-create-address';
import { auditCommand, conflict, isUniqueViolation } from './shipment-create-audit';
import {
  accountForActor,
  accountNotUsable,
  actorGranted,
  createRefusal,
  createRequest,
  refuse,
  retryAccount,
} from './shipment-create-account';
import {
  UNKNOWN,
  lookupStep,
  openWhere,
  readCommand,
  settleCommand,
  type Result,
} from './shipment-create-outcome';
import {
  commandView,
  createCommandInput,
  createResult,
  needsReconcile,
} from './shipment-create-policy';

type Tx = Prisma.TransactionClient;
const CREATED = { status: 'CREATED', failure_code: null } as const;
/** A first attempt's request, or a replay's reconcile decision, granted in the claim snapshot (D5). */
type Claim = {
  command: ShipmentCreateCommand;
  request?: CarrierCreateRequest;
  reconcile?: boolean;
};
/** The request driving a step: its correlation id and the acting user, for audit. */
type Ctx = { cid: string; actor: ActorContext };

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
    @Inject(CARRIER_CREATE_GATEWAY) private readonly gateway: CarrierCreateGateway,
    @Inject(CARRIER_ADDRESS_READER) private readonly addresses: CarrierAddressReader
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
    const ctx: Ctx = { cid, actor };
    if (claim.request) command = await this.attempt(command, claim.request, ctx);
    else if (claim.reconcile) command = await this.reconcile(command, ctx);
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
    // The hash covers draft_id, so a replayed command belongs to the draft just authorised. A
    // replay that may reach the carrier again also needs the actor's grant on its account (D5).
    if (prior) {
      const reconcile = needsReconcile(prior, Date.now());
      if (reconcile && !(await actorGranted(tx, actor, prior.carrier_account_id)))
        accountNotUsable();
      return { command: prior, reconcile };
    }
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
    if (
      input.quote_snapshot_id &&
      !(await selectedQuoteValid(tx, merchant_id, draft.order_id, draft.id, input, account.id))
    )
      conflict(
        'QUOTE_EXPIRED',
        'Báo giá đã hết hạn hoặc bản nháp đã đổi. Hãy xác nhận báo giá mới.',
        'REFRESH_QUOTE'
      );
    const refusal = await createRefusal(tx, this.registry, this.gateway, merchant_id, account);
    if (refusal) refuse(refusal, this.gateway.configurationIssue?.(account.carrier_code));
    // FEAT-ADR-02 D10: the recipient in the carrier's identifiers, or a refusal before any write.
    const target = { merchant_id, draft_id: draft.id };
    const recipient = await recipientAddress(
      this.addresses,
      tx,
      target,
      account.carrier_code,
      new Date()
    );
    if (!recipient.mapped) addressNotMapped(recipient);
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
        quote_snapshot_id: input.quote_snapshot_id,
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
    return {
      command,
      request: await createRequest(
        tx,
        command,
        account,
        recipient.ids,
        origin.warehouse_id,
        recipient.pickup
      ),
    };
  }

  /** One carrier create call for a claimed attempt, then its outcome is recorded. */
  private async attempt(command: ShipmentCreateCommand, request: CarrierCreateRequest, ctx: Ctx) {
    const outcome = await withDeadline(() => this.gateway.create(request), normalizeCreate, {
      kind: 'OUTCOME_UNKNOWN',
    } as const);
    return this.settle(command, createResult(outcome), false, ctx);
  }

  /**
   * Reconcile before retry (BR-IDEM-02): look the attempt up by client reference and follow the
   * decision table. A new create call is sent only after a verified NOT_FOUND past the window, under
   * a fresh claim that bumps the attempt, so concurrent replays cannot both send it.
   */
  private async reconcile(command: ShipmentCreateCommand, ctx: Ctx) {
    const step = await lookupStep(this.db, this.gateway, command);
    const { waybill_code = null } = step.step === 'CREATED' ? step : {};
    if (waybill_code) return this.settle(command, { ...CREATED, waybill_code }, false, ctx);
    if (step.step !== 'RETRY') return this.settle(command, UNKNOWN, step.step === 'MANUAL', ctx);
    const retry = await inScopeSnapshot(this.db, (tx) => this.reclaim(tx, command, ctx));
    if (retry === 'MANUAL') return this.settle(command, UNKNOWN, true, ctx);
    if (!retry) return this.read(command);
    return this.attempt(retry.command, retry.request, ctx);
  }

  /**
   * Claims the next attempt of an unknown command; null when another request claimed it first. The
   * account, its warehouse binding, the actor's grant and the create capability are checked first;
   * when any fails nothing is written and the lineage stops for a person ('MANUAL').
   */
  private async reclaim(tx: Tx, command: ShipmentCreateCommand, ctx: Ctx) {
    const { id, merchant_id } = command;
    const account = await retryAccount(tx, this.registry, this.gateway, ctx.actor, command);
    if (!account) return 'MANUAL' as const;
    // D10: a retry resolves again at its own instant; an unmapped address stops for a person.
    const now = new Date();
    const recipient = await recipientAddress(
      this.addresses,
      tx,
      command,
      account.carrier_code,
      now
    );
    if (!recipient.mapped) return 'MANUAL' as const;
    const moved = await tx.shipmentCreateCommand.updateMany({
      where: { ...openWhere(command), status: { in: ['CREATING', 'CREATE_OUTCOME_UNKNOWN'] } },
      data: { status: 'CREATING', attempt: command.attempt + 1, claimed_at: now, updated_at: now },
    });
    if (moved.count !== 1) return null;
    await tx.shipmentDraft.updateMany({
      where: { id: command.draft_id, merchant_id },
      data: { status: 'CREATING', updated_by: ctx.actor.userId, updated_at: now },
    });
    const next = await tx.shipmentCreateCommand.findFirstOrThrow({ where: { id, merchant_id } });
    const user = ctx.actor.userId;
    await auditCommand(tx, merchant_id, user, 'SHIPMENT_CREATE_RETRY', next, ctx.cid, {});
    return {
      command: next,
      request: await createRequest(tx, next, account, recipient.ids, undefined, recipient.pickup),
    };
  }

  /** Records an outcome for the attempt this request holds (FEAT-SHP-02 D3, D11, D14). */
  private settle(command: ShipmentCreateCommand, result: Result, manual: boolean, ctx: Ctx) {
    const by = { cid: ctx.cid, user_id: ctx.actor.userId };
    return settleCommand(this.db, command, result, by, { manual });
  }

  private read(command: ShipmentCreateCommand) {
    return readCommand(this.db, command);
  }
}
