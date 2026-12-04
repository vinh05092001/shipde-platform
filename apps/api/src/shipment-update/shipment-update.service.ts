import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, ShipmentUpdateCommand } from '@prisma/client';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { withDeadline } from '../shipment-create/carrier-create-gateway';
import {
  accountNotUsable,
  activeAccount,
  actorGranted,
  type Account,
} from '../shipment-create/shipment-create-account';
import { conflict, isUniqueViolation } from '../shipment-create/shipment-create-audit';
import { clientReference } from '../shipment-create/shipment-create-policy';
import {
  authorize,
  notFound,
  orderAccess,
  scopeForbidden,
  versionContent,
  versionData,
} from '../shipment-drafts/shipment-draft-access';
import {
  changedFields,
  draftKey,
  mergeContent,
  noChanges,
} from '../shipment-drafts/shipment-draft-input';
import {
  CARRIER_UPDATE_GATEWAY,
  normalizeUpdate,
  type CarrierUpdateGateway,
  type CarrierUpdateRequest,
} from './carrier-update-gateway';
import {
  OPEN_STATUSES,
  priceAffecting,
  requoteRequired,
  updateCommandInput,
  updateResult,
  updateView,
} from './shipment-update-policy';

type Tx = Prisma.TransactionClient;
type Input = ReturnType<typeof updateCommandInput>;
type Claim = { command: ShipmentUpdateCommand; request?: CarrierUpdateRequest };
type Ctx = { cid: string; actor: ActorContext };

/**
 * FEAT-SHP-05 update of a created shipment. One repeatable-read snapshot authorises, checks status,
 * version, requote confirmation, account and capability, then writes the new draft version (not yet
 * current) and the command; the carrier is called after it commits, and the outcome is recorded by
 * a conditional update. Only UPDATED moves the draft to the new version (D2, D4).
 */
@Injectable()
export class ShipmentUpdateService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: CapabilityRegistry,
    @Inject(CARRIER_UPDATE_GATEWAY) private readonly gateway: CarrierUpdateGateway
  ) {}

  async update(actor: ActorContext, draftId: string, body: unknown, key: unknown, cid: string) {
    const idempotency_key = draftKey(key);
    const input = updateCommandInput(body);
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
        // A concurrent update with this key or for this shipment committed after the snapshot
        // began: run once more, so the new snapshot replays or reports it.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2) this.inProgress();
      }
    }
    let command = claim.command;
    if (claim.request) command = await this.send(command, claim.request, { cid, actor });
    return { data: updateView(command), meta: { correlation_id: cid } };
  }

  private async claim(
    tx: Tx,
    actor: ActorContext,
    draft_id: string | null,
    input: Input,
    idempotency_key: string,
    request_hash: string,
    cid: string
  ): Promise<Claim> {
    const merchant_id = actor.merchantId;
    const scopes = await authorize(this.rbac, tx, actor);
    const draft = draft_id
      ? await tx.shipmentDraft.findFirst({
          where: { id: draft_id, merchant_id },
          include: {
            order: { select: { branch_id: true, warehouse_id: true } },
            create_command: true,
          },
        })
      : null;
    const access = draft ? await orderAccess(tx, merchant_id, scopes, draft.order) : 'none';
    if (!draft || access === 'none') notFound();
    if (access !== 'write') scopeForbidden();
    const prior = await tx.shipmentUpdateCommand.findFirst({
      where: { merchant_id, idempotency_key },
    });
    if (prior && prior.request_hash !== request_hash)
      conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho yêu cầu khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    // The hash covers draft_id, so a replayed command belongs to the shipment just authorised.
    if (prior) return { command: prior };
    // BR-SHP-01: only a shipment the carrier created, before pickup, can be updated (D2).
    const created = draft.create_command;
    if (draft.status !== 'CREATED' || created?.status !== 'CREATED' || !created.waybill_code)
      conflict(
        'SHIPMENT_NOT_UPDATABLE',
        'Trạng thái vận đơn không cho phép sửa',
        draft.status === 'DRAFT' ? 'EDIT_DRAFT' : 'RELOAD_SHIPMENT'
      );
    const open = await tx.shipmentUpdateCommand.findFirst({
      where: { merchant_id, draft_id: draft.id, status: { in: OPEN_STATUSES } },
      select: { id: true },
    });
    if (open) this.inProgress();
    if (draft.version !== input.version)
      conflict('VERSION_CONFLICT', 'Vận đơn đã được người khác sửa', 'RELOAD_SHIPMENT', {
        current_version: draft.version,
      });
    const current = await tx.shipmentDraftVersion.findFirst({
      where: { draft_id: draft.id, merchant_id, version: draft.version },
    });
    if (!current) throw new Error('shipment draft version missing');
    const before = versionContent(current);
    const after = mergeContent(before, input.changes);
    const changed_fields = changedFields(before, after);
    if (!changed_fields.length) noChanges();
    const price_affecting = priceAffecting(changed_fields);
    if (price_affecting && !input.confirm_requote) requoteRequired(changed_fields);
    const account = await activeAccount(tx, merchant_id, created.carrier_account_id);
    if (!account || !(await actorGranted(tx, actor, account.id))) accountNotUsable();
    await this.capability(tx, merchant_id, account, changed_fields);
    // Version rows are append-only; a failed update keeps its row, so the next one goes past it.
    const last = await tx.shipmentDraftVersion.aggregate({
      where: { draft_id: draft.id, merchant_id },
      _max: { version: true },
    });
    const new_version = (last._max.version ?? draft.version) + 1;
    await tx.shipmentDraftVersion.create({
      data: {
        merchant_id,
        draft_id: draft.id,
        version: new_version,
        created_by: actor.userId,
        ...versionData(after),
      },
    });
    const command = await tx.shipmentUpdateCommand.create({
      data: {
        id: randomUUID(),
        merchant_id,
        draft_id: draft.id,
        base_version: draft.version,
        new_version,
        idempotency_key,
        request_hash,
        status: 'UPDATING',
        changed_fields,
        price_affecting,
        created_by: actor.userId,
      },
    });
    await this.audit(tx, actor.userId, 'SHIPMENT_UPDATE_REQUESTED', command, cid, {
      base_version: draft.version,
      new_version,
      changed_fields,
      price_affecting,
    });
    const request: CarrierUpdateRequest = Object.freeze({
      merchant_id,
      carrier_account_id: account.id,
      carrier_code: account.carrier_code,
      environment: account.environment,
      waybill_code: created.waybill_code,
      client_reference: clientReference(created.id),
      changed_fields: Object.freeze([...changed_fields]),
      ...after,
    });
    return { command, request };
  }

  /**
   * Capability gate before any write (CARRIER-ADAPTER): a wired update adapter and UPDATE evidence;
   * a COD change also needs UPDATE_COD (D5). A refusal is 422 with nothing written.
   */
  private async capability(tx: Tx, merchant_id: string, account: Account, changed: string[]) {
    if (!this.gateway.supportsUpdate(account.carrier_code)) this.refuse(false);
    const needed = changed.includes('cod_vnd') ? ['UPDATE', 'UPDATE_COD'] : ['UPDATE'];
    for (const capability of needed) {
      const decision = await this.registry.check(tx, {
        merchant_id,
        account_id: account.id,
        capability,
      });
      if (!decision.allowed) this.refuse(decision.outcome === 'TEMPORARILY_UNAVAILABLE');
    }
  }

  /** One carrier call, outside any transaction and bounded by the deadline; then the outcome. */
  private async send(command: ShipmentUpdateCommand, request: CarrierUpdateRequest, ctx: Ctx) {
    const outcome = await withDeadline(() => this.gateway.update(request), normalizeUpdate, {
      kind: 'OUTCOME_UNKNOWN',
    } as const);
    const result = updateResult(outcome, command.price_affecting);
    return inScopeSnapshot(this.db, async (tx) => {
      const { id, merchant_id } = command;
      const now = new Date();
      const moved = await tx.shipmentUpdateCommand.updateMany({
        where: { id, merchant_id, status: 'UPDATING' },
        data: { ...result, updated_at: now },
      });
      if (moved.count === 1) {
        // Only an applied update makes the new content current; the base must still be current.
        if (result.status === 'UPDATED')
          await tx.shipmentDraft.updateMany({
            where: { id: command.draft_id, merchant_id, version: command.base_version },
            data: { version: command.new_version, updated_by: ctx.actor.userId, updated_at: now },
          });
        await this.audit(tx, ctx.actor.userId, 'SHIPMENT_UPDATE_OUTCOME', command, ctx.cid, {
          status: result.status,
          failure_code: result.failure_code,
          fee_recorded: result.fee_vnd !== null,
        });
      }
      return tx.shipmentUpdateCommand.findFirstOrThrow({ where: { id, merchant_id } });
    });
  }

  private refuse(unavailable: boolean): never {
    throw new CanonicalApiException(
      422,
      unavailable ? 'CARRIER_UNAVAILABLE' : 'CARRIER_UNSUPPORTED',
      unavailable
        ? 'Hãng vận chuyển đang tạm gián đoạn, chưa gửi yêu cầu sửa vận đơn'
        : 'Chưa có xác nhận năng lực sửa vận đơn cho tài khoản này (cần đối tác xác nhận)',
      unavailable,
      unavailable ? 'RETRY_LATER' : 'CONTACT_CARRIER'
    );
  }

  private inProgress(): never {
    conflict(
      'SHIPMENT_UPDATE_IN_PROGRESS',
      'Vận đơn đang có một yêu cầu sửa chưa có kết quả',
      'RELOAD_SHIPMENT'
    );
  }

  /** Ids, versions, field names and codes only: never the new values, the note or the fee. */
  private audit(
    tx: Tx,
    user_id: string,
    action: string,
    command: ShipmentUpdateCommand,
    cid: string,
    facts: object
  ) {
    return tx.auditLog.create({
      data: {
        merchant_id: command.merchant_id,
        user_id,
        actor: user_id,
        action,
        entity_type: 'ShipmentUpdateCommand',
        entity_id: command.id,
        new_value: {
          draft_id: command.draft_id,
          correlation_id: auditCorrelationId(cid),
          ...facts,
        } as Prisma.InputJsonObject,
      },
    });
  }
}
