import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  authorize,
  draftView,
  notFound,
  orderAccess,
  orderContent,
  scopeForbidden,
  versionContent,
  versionData,
} from './shipment-draft-access';
import {
  changedFields,
  createDraftInput,
  draftKey,
  mergeContent,
  noChanges,
  updateDraftInput,
} from './shipment-draft-input';
import { auditCorrelationId } from '../audit/audit-correlation';

type Tx = Prisma.TransactionClient;
type Keyed = { merchant_id: string; create_idempotency_key: string; create_request_hash: string };
type CreateInput = ReturnType<typeof createDraftInput>;
const ORDER_FIELDS = {
  id: true,
  branch_id: true,
  warehouse_id: true,
  declared_weight_g: true,
  dimensions: true,
  item_value: true,
  cod_amount: true,
  fee_payer: true,
  note: true,
} as const;

function conflict(code: string, message: string, next_action: string, extra?: object): never {
  throw new CanonicalApiException(409, code, message, false, next_action, undefined, undefined, {
    ...extra,
  });
}

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class ShipmentDraftsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Creates the draft for a source order, or replays the draft this key already names (D4, D5). */
  async create(actor: ActorContext, body: unknown, key: unknown, cid: string) {
    const create_idempotency_key = draftKey(key);
    const input = createDraftInput(body);
    const create_request_hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const keyed: Keyed = {
      merchant_id: actor.merchantId,
      create_idempotency_key,
      create_request_hash,
    };
    for (let attempt = 1; ; attempt++) {
      try {
        return { data: await this.insert(actor, input, keyed, cid), meta: { correlation_id: cid } };
      } catch (error) {
        // A concurrent create with this key or for this order committed after this snapshot began:
        // run once more, so the new snapshot sees it and replays or reports it.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2)
          conflict('SHIPMENT_DRAFT_EXISTS', 'Đơn hàng đã có bản nháp vận đơn', 'RELOAD_DRAFT');
      }
    }
  }

  /**
   * One snapshot decides the whole create: permission, write scope on the order, then the key, then
   * the open draft. A replay is authorised exactly like a first create, and the key is looked up in
   * the same snapshot as the open draft, so a concurrent identical create is either seen by key
   * (replayed) or not seen at all (its commit surfaces as a unique violation and the caller retries).
   */
  private insert(actor: ActorContext, input: CreateInput, keyed: Keyed, cid: string) {
    const { merchant_id } = keyed;
    return inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      // Recipient columns are never read: a draft holds no PII (D6).
      const order = await tx.order.findFirst({
        where: { id: input.source_order_id, merchant_id },
        select: ORDER_FIELDS,
      });
      const access = order ? await orderAccess(tx, merchant_id, scopes, order) : 'none';
      if (!order || access === 'none') notFound();
      if (access !== 'write') scopeForbidden();
      const prior = await tx.shipmentDraft.findFirst({
        where: { merchant_id, create_idempotency_key: keyed.create_idempotency_key },
        select: { id: true, create_request_hash: true },
      });
      if (prior && prior.create_request_hash !== keyed.create_request_hash)
        conflict(
          'IDEMPOTENCY_CONFLICT',
          'Khóa đã được dùng cho một bản nháp khác',
          'USE_NEW_IDEMPOTENCY_KEY'
        );
      // The hash covers source_order_id, so a replayed draft belongs to the order just authorised.
      if (prior) return this.view(tx, merchant_id, prior.id);
      const open = await tx.shipmentDraft.findFirst({
        // A draft being created or created still holds the order; a failed create frees it.
        where: { merchant_id, order_id: order.id, status: { not: 'CREATE_FAILED' } },
        select: { id: true },
      });
      if (open)
        conflict(
          'SHIPMENT_DRAFT_EXISTS',
          'Đơn hàng đã có bản nháp vận đơn',
          'OPEN_EXISTING_DRAFT',
          { draft_id: open.id }
        );
      const content = mergeContent(orderContent(order), input.overrides);
      const draft = await tx.shipmentDraft.create({
        data: {
          ...keyed,
          order_id: order.id,
          created_by: actor.userId,
          updated_by: actor.userId,
          versions: { create: { version: 1, created_by: actor.userId, ...versionData(content) } },
        },
        select: { id: true },
      });
      await this.audit(tx, actor, 'SHIPMENT_DRAFT_CREATE', draft.id, {
        correlation_id: auditCorrelationId(cid),
        source_order_id: order.id,
        version: 1,
        overridden_fields: Object.keys(input.overrides),
      });
      return this.view(tx, merchant_id, draft.id);
    });
  }

  private async view(tx: Tx, merchant_id: string, id: string) {
    const draft = await this.findDraft(tx, merchant_id, id);
    if (!draft) throw new Error('shipment draft missing');
    return draftView(draft, await this.currentVersion(tx, draft));
  }

  /** Reads one draft with its current version. Foreign, missing and out-of-scope ids are one 404. */
  async detail(actor: ActorContext, id: string, cid: string) {
    const merchant_id = actor.merchantId;
    const view = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const draft = await this.findDraft(tx, merchant_id, id);
      if (!draft || (await orderAccess(tx, merchant_id, scopes, draft.order)) === 'none')
        return null;
      return draftView(draft, await this.currentVersion(tx, draft));
    });
    if (!view) notFound();
    return { data: view, meta: { correlation_id: cid } };
  }

  /** Saves a new version when `version` is still current; a stale edit is 409 VERSION_CONFLICT (D3). */
  async update(actor: ActorContext, id: string, body: unknown, cid: string) {
    const input = updateDraftInput(body);
    const merchant_id = actor.merchantId;
    const view = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const draft = await this.findDraft(tx, merchant_id, id);
      const access = draft ? await orderAccess(tx, merchant_id, scopes, draft.order) : 'none';
      if (!draft || access === 'none') notFound();
      if (access !== 'write') scopeForbidden();
      // BR-SHP-01: once the create command claimed the draft, its content is the booked parcel.
      if (draft.status !== 'DRAFT')
        conflict(
          'SHIPMENT_NOT_EDITABLE',
          'Vận đơn đã được gửi tạo, không sửa bản nháp',
          'RELOAD_DRAFT'
        );
      if (draft.version !== input.version)
        conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', 'RELOAD_DRAFT', {
          current_version: draft.version,
        });
      const before = versionContent(await this.currentVersion(tx, draft));
      const after = mergeContent(before, input.changes);
      const changed_fields = changedFields(before, after);
      if (!changed_fields.length) noChanges();
      const version = draft.version + 1;
      // The claim: only the row still at the expected version moves, so one concurrent save wins.
      const claimed = await tx.shipmentDraft.updateMany({
        where: { id: draft.id, merchant_id, version: draft.version, status: 'DRAFT' },
        data: { version, updated_by: actor.userId, updated_at: new Date() },
      });
      if (claimed.count !== 1)
        conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', 'RELOAD_DRAFT');
      await tx.shipmentDraftVersion.create({
        data: {
          merchant_id,
          draft_id: draft.id,
          version,
          created_by: actor.userId,
          ...versionData(after),
        },
      });
      await this.audit(tx, actor, 'SHIPMENT_DRAFT_UPDATE', draft.id, {
        correlation_id: auditCorrelationId(cid),
        source_order_id: draft.order_id,
        version,
        changed_fields,
      });
      return this.view(tx, merchant_id, draft.id);
    });
    return { data: view, meta: { correlation_id: cid } };
  }

  private findDraft(tx: Tx, merchant_id: string, id: string) {
    if (!isUuid(id)) return null;
    return tx.shipmentDraft.findFirst({
      where: { id: id.toLowerCase(), merchant_id },
      include: { order: { select: { branch_id: true, warehouse_id: true } } },
    });
  }

  private async currentVersion(
    tx: Tx,
    draft: { id: string; merchant_id: string; version: number }
  ) {
    const row = await tx.shipmentDraftVersion.findFirst({
      where: { draft_id: draft.id, merchant_id: draft.merchant_id, version: draft.version },
    });
    // The version row is written in the same transaction as the pointer; a gap is a data fault.
    if (!row) throw new Error('shipment draft version missing');
    return row;
  }

  /** Audit holds ids, version and field names only; the note text never leaves the draft. */
  private audit(tx: Tx, actor: ActorContext, action: string, id: string, facts: object) {
    return tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type: 'ShipmentDraft',
        entity_id: id,
        new_value: redactSensitiveData(facts) as Prisma.InputJsonObject,
      },
    });
  }
}
