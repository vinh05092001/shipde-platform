import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ReturnCustody, ReturnCustodyEvent } from '@shipde/contracts';
import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { orderAccess } from '../shipment-drafts/shipment-draft-access';
import {
  assertEligibleHolder,
  authorizeRead,
  authorizeWrite,
  lockReturn,
  requireAccess,
} from './custody-access';
import { eventView, nextEvent, pageIntact } from './custody-chain';
import {
  type BodyProblem,
  bodyRejected,
  custodyQuery,
  handoverBody,
  handoverKey,
  returnId,
} from './custody-input';

type Tx = Prisma.TransactionClient;
export type HandoverResult = { event: ReturnCustodyEvent; replayed: boolean };

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

function conflict(code: string, message: string): never {
  throw new CanonicalApiException(409, code, message);
}

@Injectable()
export class ReturnCustodyService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D1/D7/D11: the custody history of one return, newest first. Reading it is itself custody
   * evidence, so the read appends its ACCESS event (sealed into the chain) in the same transaction.
   * Pages are counted over the events with `seq <= as_of_seq`: without an anchor that is this read's
   * own event, so page 1 shows it; the anchor used is returned so later pages stay fixed although
   * every read appends. READ COMMITTED: the return-row lock serializes appends, and every read after
   * it must see the head committed by whoever held the lock before.
   */
  async history(
    actor: ActorContext,
    rawId: unknown,
    rawQuery: Record<string, unknown>,
    bodyProblem?: BodyProblem
  ) {
    return this.db.$transaction(
      async (tx) => {
        const scopes = await authorizeRead(tx, this.rbac, actor);
        if (bodyProblem) bodyRejected(bodyProblem);
        const id = returnId(rawId);
        const parsed = custodyQuery(rawQuery);
        const origin = await lockReturn(tx, actor.merchantId, id);
        requireAccess(await orderAccess(tx, actor.merchantId, scopes, origin), 'read');
        const own = await this.append(tx, actor, id, {
          event_type: 'ACCESS',
          from_user_id: null,
          to_user_id: null,
        });
        const query = { ...parsed, as_of_seq: Math.min(parsed.as_of_seq ?? own.seq, own.seq) };
        const rows = await tx.returnCustodyEvent.findMany({
          where: {
            return_record_id: id,
            merchant_id: actor.merchantId,
            seq: { lte: query.as_of_seq },
          },
          orderBy: { seq: 'desc' },
          skip: (query.page - 1) * query.page_size,
          // One extra (older) event links the page's oldest event to its predecessor.
          take: query.page_size + 1,
        });
        const page = rows.slice(0, query.page_size);
        const data: ReturnCustody = {
          return_id: id,
          current_holder_user_id: await this.holder(tx, actor.merchantId, id),
          page_chain_intact: pageIntact(page, rows[query.page_size] ?? null),
          events: page.map(eventView),
        };
        return { data, query };
      },
      { isolationLevel: 'ReadCommitted' }
    );
  }

  /**
   * D3: records one handover from the current holder to `to_user_id`. An Idempotency-Key names one
   * handover per shop forever: the same request replays it, another request with the key is 409.
   * A concurrent first use of the key on another return loses the unique race and is retried once.
   */
  async handover(
    actor: ActorContext,
    rawId: unknown,
    body: unknown,
    key: unknown,
    bodyProblem?: BodyProblem
  ): Promise<HandoverResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.$transaction(
          (tx) => this.handoverIn(tx, actor, rawId, body, key, bodyProblem),
          { isolationLevel: 'ReadCommitted' }
        );
      } catch (error) {
        if (attempt >= 2 || !isUniqueViolation(error)) throw error;
      }
    }
  }

  private async handoverIn(
    tx: Tx,
    actor: ActorContext,
    rawId: unknown,
    body: unknown,
    key: unknown,
    bodyProblem?: BodyProblem
  ): Promise<HandoverResult> {
    const merchant_id = actor.merchantId;
    const scopes = await authorizeWrite(tx, this.rbac, actor);
    if (bodyProblem) bodyRejected(bodyProblem);
    const id = returnId(rawId);
    const { to_user_id } = handoverBody(body);
    const idempotency_key = handoverKey(key);
    const request_hash = createHash('sha256')
      .update(JSON.stringify(['ret-handover-v1', id, to_user_id]), 'utf8')
      .digest('hex');
    const origin = await lockReturn(tx, merchant_id, id);
    requireAccess(await orderAccess(tx, merchant_id, scopes, origin), 'write');
    const prior = await tx.returnCustodyEvent.findFirst({
      where: { merchant_id, idempotency_key },
    });
    if (prior && prior.request_hash !== request_hash)
      conflict('IDEMPOTENCY_CONFLICT', 'Khóa đã được dùng cho yêu cầu khác');
    if (prior) return { event: eventView(prior), replayed: true };
    const from_user_id = await this.holder(tx, merchant_id, id);
    if (from_user_id === to_user_id)
      conflict('CUSTODY_SAME_HOLDER', 'Người nhận đang giữ hàng hoàn này');
    await assertEligibleHolder(tx, this.rbac, merchant_id, to_user_id, origin);
    const event = await this.append(tx, actor, id, {
      event_type: 'HANDOVER',
      from_user_id,
      to_user_id,
      idempotency_key,
      request_hash,
    });
    return { event: eventView(event), replayed: false };
  }

  /** The receiver of the newest handover; null until the first handover is recorded. */
  private async holder(tx: Tx, merchant_id: string, id: string): Promise<string | null> {
    const last = await tx.returnCustodyEvent.findFirst({
      where: { return_record_id: id, merchant_id, event_type: 'HANDOVER' },
      orderBy: { seq: 'desc' },
      select: { to_user_id: true },
    });
    return last?.to_user_id ?? null;
  }

  /** Appends the next sealed event; the caller holds the return-row lock (D4). */
  private async append(
    tx: Tx,
    actor: ActorContext,
    return_record_id: string,
    e: {
      event_type: 'HANDOVER' | 'ACCESS';
      from_user_id: string | null;
      to_user_id: string | null;
      idempotency_key?: string;
      request_hash?: string;
    }
  ) {
    // The chain head of this shop's return only: an event of another shop never links in.
    const head = await tx.returnCustodyEvent.findFirst({
      where: { return_record_id, merchant_id: actor.merchantId },
      orderBy: { seq: 'desc' },
      select: { seq: true, event_hash: true },
    });
    const sealed = nextEvent(head, {
      merchant_id: actor.merchantId,
      return_record_id,
      event_type: e.event_type,
      actor_user_id: actor.userId,
      from_user_id: e.from_user_id,
      to_user_id: e.to_user_id,
      // Server time only, at millisecond precision so the stored value reproduces the seal.
      occurred_at: new Date(),
    });
    return tx.returnCustodyEvent.create({
      data: {
        ...sealed,
        idempotency_key: e.idempotency_key ?? null,
        request_hash: e.request_hash ?? null,
      },
    });
  }
}
