import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService, isDeadlockOrSerializationError } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { assertLiveSession, readShopActor, replyForbidden } from './support-live-actor';
import { replyInput, replyKey, replyPage } from './support.reply.dto';
import { isUuid } from './support.query';

type Tx = Prisma.TransactionClient;
const MISSING = Symbol('missing');
const reply = { id: true, request_id: true, author_role: true, message: true, created_at: true };

function retryable(err: unknown) {
  return (err as { code?: unknown })?.code === 'P2002' || isDeadlockOrSerializationError(err);
}

/** Shop thread replies (FEAT-SUP-01 A2): tenant-scoped, idempotent, audited without message text. */
@Injectable()
export class SupportReplyService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async add(actor: ActorContext, id: string, body: unknown, key: unknown, correlationId: string) {
    // One retry: a same-key race loses on the unique index and then replays the winner's reply.
    for (let attempt = 0; ; attempt++) {
      try {
        const out = await this.db.$transaction(
          (tx) => this.addIn(tx, actor, id, body, key, correlationId),
          { isolationLevel: 'RepeatableRead' }
        );
        return out === MISSING
          ? this.notFound(actor, id, correlationId, 'SUPPORT_REPLY_DENIED')
          : out;
      } catch (err) {
        if (err instanceof CanonicalApiException || !retryable(err)) throw err;
        if (attempt > 0)
          throw new CanonicalApiException(
            HttpStatus.CONFLICT,
            'CONCURRENT_MODIFICATION',
            'Yêu cầu hỗ trợ vừa được cập nhật. Vui lòng thử lại.',
            true
          );
      }
    }
  }

  private async addIn(
    tx: Tx,
    actor: ActorContext,
    id: string,
    body: unknown,
    key: unknown,
    correlationId: string
  ) {
    // Lock order: user, session, role, role_permissions (rbac), then the ticket row.
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    await assertLiveSession(tx, actor);
    const merchant_id = actor.merchantId;
    if (
      !merchant_id ||
      actorSnapshot.role === 'PLATFORM_ADMIN' ||
      !permSet.has('support:request_reply')
    )
      return replyForbidden();
    const idempotency_key = replyKey(key);
    const input = replyInput(body);
    if (!isUuid(id)) return MISSING;
    const [ticket] = await tx.$queryRaw<{ status: string; version: number }[]>`
      SELECT status::text AS status, version FROM support_requests
      WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
    if (!ticket) return MISSING;
    const receipt = { request_id: id, author_id: actor.userId, idempotency_key };
    const where = { request_id_author_id_idempotency_key: receipt };
    const prior = await tx.supportReply.findUnique({ where, select: { request_hash: true } });
    if (prior && prior.request_hash !== input.request_hash)
      throw new CanonicalApiException(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã dùng cho nội dung khác'
      );
    if (prior) return { data: await tx.supportReply.findUniqueOrThrow({ where, select: reply }) };
    if (ticket.status === 'RESOLVED')
      throw new CanonicalApiException(
        409,
        'SUPPORT_REQUEST_RESOLVED',
        'Yêu cầu đã được giải quyết. Hãy mở lại yêu cầu để tiếp tục trao đổi.'
      );
    // ST-SUP-01: a shop reply answers WAITING_FOR_SHOP and hands the ticket back to Ship Dễ.
    const status = ticket.status === 'WAITING_FOR_SHOP' ? 'IN_PROGRESS' : ticket.status;
    const data = await tx.supportReply.create({
      data: {
        merchant_id,
        ...receipt,
        author_role: 'SHOP',
        ...input,
      },
      select: reply,
    });
    await tx.supportRequest.update({
      where: { merchant_id_id: { merchant_id, id } },
      data: { status: status as 'OPEN' | 'IN_PROGRESS', version: { increment: 1 } },
    });
    // The message can contain bank details or addresses: audit only structured event facts.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'SUPPORT_REPLY_ADD',
        entity_type: 'SupportRequest',
        entity_id: id,
        old_value: { status: ticket.status, version: ticket.version },
        new_value: redactSensitiveData({
          correlation_id: correlationId,
          reply_id: data.id,
          status,
          version: ticket.version + 1,
        }) as Prisma.InputJsonObject,
      },
    });
    return { data };
  }

  async thread(actor: ActorContext, id: string, query: Record<string, unknown>, cid: string) {
    const out = await this.db.$transaction(
      async (tx) => {
        await readShopActor(tx, this.rbac, actor, 'support:request_read');
        const page = replyPage(query);
        const ticket =
          isUuid(id) &&
          (await tx.supportRequest.findFirst({
            where: { id, merchant_id: actor.merchantId },
            select: { id: true },
          }));
        if (!ticket) return MISSING;
        const data = await tx.supportReply.findMany({
          where: { merchant_id: actor.merchantId, request_id: id },
          orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
          skip: page.offset,
          take: page.limit,
          select: reply,
        });
        return { data, meta: { correlation_id: cid, ...page } };
      },
      { isolationLevel: 'RepeatableRead' }
    );
    return out === MISSING ? this.notFound(actor, id, cid, 'SUPPORT_REQUEST_READ_DENIED') : out;
  }

  /** Missing and foreign tickets look alike; the denial is audited after the rollback. */
  private async notFound(
    actor: ActorContext,
    id: string,
    correlationId: string,
    action: string
  ): Promise<never> {
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type: 'SupportRequest',
        entity_id: isUuid(id) ? id : 'invalid-id',
        new_value: { correlation_id: correlationId },
      },
    });
    throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy yêu cầu hỗ trợ');
  }
}
