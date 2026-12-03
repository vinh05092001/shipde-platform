import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { orderScopes, type OrderScopes } from '../orders/order-scope';
import { PII_UNMASK } from '../orders/order-view';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import { assertLiveSession } from '../tracking/tracking-actor';
import { printInput, printSettings, type PrintInput } from './label-print-input';
import { dbNow, LABEL_PERMISSION, loadLabel } from './label.service';

type Tx = Prisma.TransactionClient;
type Loaded = NonNullable<Awaited<ReturnType<typeof loadLabel>>>;
type Outcome = { refused: string } | { items: PrintedItem[]; printed_at: string };
export type PrintedItem = ReturnType<typeof printedItem>;

/**
 * D4: the whole snapshot runs at most this many times, whether it failed on a print number a
 * concurrent print took first (P2002) or aborted on serialization or deadlock (40001/40P01/P2034).
 */
const SNAPSHOT_ATTEMPTS = 3;

function printedItem(
  label: Loaded,
  print_number: number,
  settings: ReturnType<typeof printSettings>
) {
  return {
    shipment_id: label.view.shipment_id,
    print_number,
    reprint: print_number > 1,
    ...settings,
    label: label.view,
  };
}

function isUniqueViolation(err: unknown) {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** D5: a label a selected shipment cannot have names that shipment's position in the request. */
async function atIndex(index: number, load: () => Promise<Loaded | null>) {
  try {
    return await load();
  } catch (err) {
    if (!(err instanceof CanonicalApiException) || err.code !== 'LABEL_NOT_AVAILABLE') throw err;
    throw new CanonicalApiException(
      409,
      'LABEL_NOT_AVAILABLE',
      'Một vận đơn đã chọn không in được nhãn',
      false,
      undefined,
      (err.fields ?? []).map((f) => ({ ...f, field: `shipment_ids[${index}].${f.field}` }))
    );
  }
}

/** FEAT-LBL-02 A1: print or reprint one or many labels, numbered and audited in one snapshot. */
@Injectable()
export class LabelPrintService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async print(actor: ActorContext, body: unknown, correlationId: string) {
    const input = printInput(body);
    const outcome = await this.numbered(actor, input, correlationId);
    if (!('refused' in outcome)) return outcome;
    // D5: foreign, missing and out-of-scope ids are refused alike; the row names no foreign data.
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'LABEL_PRINT_DENIED',
        entity_type: 'Shipment',
        entity_id: outcome.refused,
        // Only a UUID correlation id is stored: a client-chosen one could carry a phone number.
        new_value: isUuid(correlationId) ? { correlation_id: correlationId } : {},
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn',
      false,
      undefined,
      [
        {
          field: `shipment_ids[${input.shipment_ids.indexOf(outcome.refused)}]`,
          code: 'NOT_FOUND',
          message: 'Không tìm thấy vận đơn',
        },
      ]
    );
  }

  /**
   * D4: the same RepeatableRead snapshot as inScopeSnapshot, but with one retry budget shared by a
   * taken print number and a serialization or deadlock abort, so mixed contention never runs a fourth
   * snapshot. Once the budget is spent the request is refused as the retryable 409, never a 500.
   */
  private async numbered(actor: ActorContext, input: PrintInput, cid: string): Promise<Outcome> {
    for (let attempt = 1; ; attempt++) {
      try {
        return (await this.db.extended.$transaction(
          (tx: Tx) => this.snapshot(tx, actor, input, cid),
          { isolationLevel: 'RepeatableRead' }
        )) as Outcome;
      } catch (err) {
        if (err instanceof CanonicalApiException) throw err;
        if (!isDeadlockOrSerializationError(err) && !isUniqueViolation(err)) throw err;
        if (attempt >= SNAPSHOT_ATTEMPTS)
          throw new CanonicalApiException(
            409,
            'PRINT_IN_PROGRESS',
            'Nhãn đang được in ở yêu cầu khác, vui lòng thử lại',
            true
          );
      }
    }
  }

  private async snapshot(tx: Tx, sessionActor: ActorContext, input: PrintInput, cid: string) {
    // D1: a write, so the actor, role and grants are locked and re-read in this snapshot.
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, sessionActor, []);
    await assertLiveSession(tx, sessionActor);
    const merchant_id = sessionActor.merchantId;
    if (!merchant_id || !permSet.has(LABEL_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền in nhãn vận đơn');
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const labels = await this.loadAll(tx, merchant_id, scopes, permSet.has(PII_UNMASK), input);
    if ('refused' in labels) return labels;
    const printed_at = await dbNow(tx);
    const ids = labels.map((label) => label.view.shipment_id);
    const prior = await tx.shipmentLabelPrint.groupBy({
      by: ['shipment_id'],
      where: { merchant_id, shipment_id: { in: ids } },
      _max: { print_number: true },
    });
    const items = labels.map((label) => {
      const last = prior.find((row) => row.shipment_id === label.view.shipment_id);
      const settings = printSettings(input.paper_size, label.sender);
      return printedItem(label, (last?._max.print_number ?? 0) + 1, settings);
    });
    // Inserted in shipment id order, so two overlapping bulk prints take index locks alike.
    const sorted = [...items].sort((a, b) => (a.shipment_id < b.shipment_id ? -1 : 1));
    await tx.shipmentLabelPrint.createMany({
      data: sorted.map((item) => ({
        merchant_id,
        shipment_id: item.shipment_id,
        print_number: item.print_number,
        paper_size: item.paper_size,
        dpi: item.dpi,
        paper_size_source: item.paper_size_source,
        printed_by: sessionActor.userId,
        printed_at,
      })),
    });
    // D6: one audit row per label; no recipient data and no printer name (merchant free text).
    await tx.auditLog.createMany({
      data: sorted.map((item) => ({
        merchant_id,
        user_id: sessionActor.userId,
        actor: sessionActor.userId,
        action: item.reprint ? 'LABEL_REPRINTED' : 'LABEL_PRINTED',
        entity_type: 'Shipment',
        entity_id: item.shipment_id,
        new_value: {
          print_number: item.print_number,
          paper_size: item.paper_size,
          paper_size_source: item.paper_size_source,
          dpi: item.dpi,
          batch_size: items.length,
          ...(isUuid(cid) && { correlation_id: cid }),
        },
      })),
    });
    return { items, printed_at };
  }

  /** D5: request order; the first shipment that cannot be printed decides the whole request. */
  private async loadAll(
    tx: Tx,
    merchant_id: string,
    scopes: OrderScopes,
    unmask: boolean,
    input: PrintInput
  ): Promise<Loaded[] | { refused: string }> {
    const labels: Loaded[] = [];
    for (const [index, id] of input.shipment_ids.entries()) {
      const label = await atIndex(index, () => loadLabel(tx, merchant_id, scopes, unmask, id));
      if (!label) return { refused: id };
      labels.push(label);
    }
    return labels;
  }
}
