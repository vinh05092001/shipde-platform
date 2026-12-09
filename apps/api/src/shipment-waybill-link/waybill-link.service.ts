import { projectViettelHistory } from '../viettel-post/viettel-status';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type ShipmentWaybillLink } from '@prisma/client';
import type { ShipmentWaybillLink as WaybillLinkView } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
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
  versionContent,
} from '../shipment-drafts/shipment-draft-access';
import { accountNotUsable, waybillLinkInput, type WaybillLinkInput } from './waybill-link-input';

type Tx = Prisma.TransactionClient;
type Outcome = { created: boolean; view: WaybillLinkView };

function conflict(code: string, message: string, next_action: string, extra?: object): never {
  throw new CanonicalApiException(409, code, message, false, next_action, undefined, undefined, {
    ...extra,
  });
}

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** The same link asked again (a retry or double click) replays it; anything else is a conflict. */
const sameLink = (link: ShipmentWaybillLink, input: WaybillLinkInput) =>
  link.draft_version === input.version &&
  link.carrier_account_id === input.carrier_account_id &&
  link.waybill_code === input.waybill_code &&
  link.source === input.source;

function linkView(
  link: ShipmentWaybillLink,
  source_order_id: string,
  carrier_code: string
): WaybillLinkView {
  return {
    shipment_id: link.shipment_id,
    draft_id: link.draft_id,
    source_order_id,
    status: 'CREATED',
    draft_version: link.draft_version,
    carrier_account_id: link.carrier_account_id,
    carrier_code: carrier_code as WaybillLinkView['carrier_code'],
    waybill_code: link.waybill_code,
    source: link.source as WaybillLinkView['source'],
    linked_by: link.linked_by,
    linked_at: link.linked_at.toISOString(),
  };
}

/**
 * FEAT-SHP-04 A1: a waybill booked outside Ship Dễ (carrier portal or by hand) becomes the shipment
 * of a draft. One RepeatableRead snapshot decides it all (D5): the locked permission and scopes,
 * the draft and its order's write scope, the carrier account grant, the waybill's uniqueness, the
 * conditional claim of the draft, the shipment and link rows and the audit row.
 */
@Injectable()
export class WaybillLinkService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async link(actor: ActorContext, id: string, body: unknown, cid: string) {
    const input = waybillLinkInput(body);
    for (let attempt = 1; ; attempt++) {
      try {
        const outcome = await inScopeSnapshot(this.db, (tx) =>
          this.apply(tx, actor, id, input, cid)
        );
        return {
          status: outcome.created ? 201 : 200,
          body: { data: outcome.view, meta: { correlation_id: cid } },
        };
      } catch (error) {
        // A concurrent link of this draft or this waybill committed after the snapshot began: run
        // once more, so the new snapshot replays it or names the conflict.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2)
          conflict(
            'WAYBILL_ALREADY_LINKED',
            'Mã vận đơn hoặc bản nháp đã được liên kết',
            'RELOAD_DRAFT'
          );
      }
    }
  }

  private async apply(
    tx: Tx,
    actor: ActorContext,
    id: string,
    input: WaybillLinkInput,
    cid: string
  ): Promise<Outcome> {
    const merchant_id = actor.merchantId;
    const scopes = await authorize(this.rbac, tx, actor);
    const draft = isUuid(id)
      ? await tx.shipmentDraft.findFirst({
          where: { id: id.toLowerCase(), merchant_id },
          include: {
            order: { select: { order_code: true, branch_id: true, warehouse_id: true } },
            waybill_link: { include: { shipment: { select: { carrier_code: true } } } },
          },
        })
      : null;
    const access = draft ? await orderAccess(tx, merchant_id, scopes, draft.order) : 'none';
    if (!draft || access === 'none') notFound();
    if (access !== 'write') scopeForbidden();
    // Write access implies a resolved sender warehouse (orderAccess), which binds the account.
    const origin = await orderOrigin(tx, merchant_id, draft.order);
    const account = await this.usableAccount(
      tx,
      actor,
      input.carrier_account_id,
      origin.warehouse_id
    );
    const prior = draft.waybill_link;
    if (prior && sameLink(prior, input))
      return { created: false, view: linkView(prior, draft.order_id, prior.shipment.carrier_code) };
    if (prior)
      conflict(
        'SHIPMENT_ALREADY_LINKED',
        'Bản nháp đã được liên kết với vận đơn khác',
        'RELOAD_DRAFT'
      );
    if (draft.status !== 'DRAFT')
      conflict('SHIPMENT_NOT_EDITABLE', 'Bản nháp đã được gửi tạo vận đơn', 'RELOAD_DRAFT');
    if (draft.version !== input.version)
      conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', 'RELOAD_DRAFT', {
        current_version: draft.version,
      });
    const taken = await tx.shipment.findFirst({
      where: { merchant_id, tracking_code: input.waybill_code },
      select: { id: true },
    });
    if (taken)
      conflict(
        'WAYBILL_ALREADY_LINKED',
        'Mã vận đơn đã thuộc một vận đơn khác của cửa hàng',
        'CHECK_WAYBILL'
      );
    // The claim: only the draft still at the expected version and still a draft moves (D5).
    const claimed = await tx.shipmentDraft.updateMany({
      where: { id: draft.id, merchant_id, version: input.version, status: 'DRAFT' },
      data: { status: 'CREATED', updated_by: actor.userId, updated_at: new Date() },
    });
    if (claimed.count !== 1)
      conflict('VERSION_CONFLICT', 'Bản nháp đã được người khác lưu', 'RELOAD_DRAFT');
    const row = await tx.shipmentDraftVersion.findFirst({
      where: { draft_id: draft.id, merchant_id, version: input.version },
    });
    if (!row) throw new Error('shipment draft version missing');
    const content = versionContent(row);
    // D6: the parcel of the linked version; the order's stored branch and warehouse keep the
    // shipment under exactly the order's scope rule.
    const shipment = await tx.shipment.create({
      data: {
        merchant_id,
        branch_id: draft.order.branch_id,
        warehouse_id: draft.order.warehouse_id,
        order_id: draft.order_id,
        order_code: draft.order.order_code,
        carrier_code: account.carrier_code,
        carrier_account_id: account.id,
        tracking_code: input.waybill_code,
        declared_weight_g: content.weight_gram,
        ...(content.length_cm !== null && {
          dimensions: {
            length: content.length_cm,
            width: content.width_cm,
            height: content.height_cm,
          },
        }),
        cod_amount: BigInt(content.cod_vnd),
        last_modified_by: actor.userId,
      },
      select: { id: true },
    });
    if (account.carrier_code === 'VIETTEL_POST' && account.environment) {
      await projectViettelHistory(tx, shipment.id, {
        merchant_id,
        carrier_account_id: account.id,
        environment: account.environment,
        waybill: input.waybill_code,
      });
    }
    // FEAT-SHP-06 D17: a new shipment makes the order live again, so a synced CANCELLED is cleared.
    // Unconditional on the status so it always takes the order row lock: a filter on the status
    // would skip a row whose CANCELLED is not yet committed, and serialising with the cancel's
    // source sync (D15) needs the lock whatever the status.
    await tx.order.updateMany({
      where: { id: draft.order_id, merchant_id },
      data: { shipping_status: null, shipping_status_at: null },
    });
    const link = await tx.shipmentWaybillLink.create({
      data: {
        merchant_id,
        draft_id: draft.id,
        draft_version: input.version,
        shipment_id: shipment.id,
        carrier_account_id: account.id,
        waybill_code: input.waybill_code,
        source: input.source,
        linked_by: actor.userId,
      },
    });
    // D8: ids, version, carrier, the validated waybill code and source only; the correlation id
    // only when it is a UUID, never client free text.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'SHIPMENT_WAYBILL_LINK',
        entity_type: 'Shipment',
        entity_id: shipment.id,
        new_value: {
          draft_id: draft.id,
          source_order_id: draft.order_id,
          draft_version: input.version,
          carrier_account_id: account.id,
          carrier_code: account.carrier_code,
          waybill_code: input.waybill_code,
          source: input.source,
          ...(isUuid(cid) && { correlation_id: cid.toLowerCase() }),
        },
      },
    });
    return { created: true, view: linkView(link, draft.order_id, account.carrier_code) };
  }

  /**
   * D4: the account the user may use for this draft, read as FEAT-AVL-02 lists it: in the shop,
   * inside the user's carrier account grants, bound to no warehouse or to the sender warehouse.
   * Its connection status is not checked, since no carrier call is made. Anything else is one 400.
   */
  private async usableAccount(
    tx: Tx,
    actor: ActorContext,
    account_id: string,
    origin_warehouse_id: string | null
  ) {
    const merchant_id = actor.merchantId;
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: {
        role: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
      },
    });
    if (!user) return accountNotUsable();
    const { role, custom_role_id, ...grants } = user;
    const account = await tx.carrierAccount.findFirst({
      where: {
        AND: [
          { merchant_id, id: account_id },
          accountScope({ owner: role === 'OWNER' && !custom_role_id, ...grants }),
          {
            OR: [
              { warehouse_id: null },
              ...(origin_warehouse_id ? [{ warehouse_id: origin_warehouse_id }] : []),
            ],
          },
        ],
      },
      select: { id: true, carrier_code: true, environment: true },
    });
    return account ?? accountNotUsable();
  }
}
