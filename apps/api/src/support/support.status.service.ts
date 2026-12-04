import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService, isDeadlockOrSerializationError } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { assertLiveSession } from './support-live-actor';
import { supportNotFound } from './support-not-found';
import { isUuid } from './support.query';
import { reopenKey, reopenWindowOpen, statusInput } from './support.status.dto';

type Tx = Prisma.TransactionClient;
type Ticket = { status: string; version: number; resolved_at: Date | null };
const MISSING = Symbol('missing');

function conflict(code: string, message: string): never {
  throw new CanonicalApiException(HttpStatus.CONFLICT, code, message);
}

/** Shop status changes (FEAT-SUP-01 A3): reopen a RESOLVED ticket within 14 days, audited. */
@Injectable()
export class SupportStatusService {
  /** The clock the 14-day window is read against; a unit test replaces it. */
  now = () => new Date();

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async change(actor: ActorContext, id: string, body: unknown, correlationId: string) {
    // One retry: a concurrent writer on the same row fails this snapshot; the retry then replays
    // the winner's reopen or reports the moved version.
    for (let attempt = 0; ; attempt++) {
      try {
        const out = await this.db.$transaction(
          (tx) => this.changeIn(tx, actor, id, body, correlationId),
          { isolationLevel: 'RepeatableRead' }
        );
        return out === MISSING
          ? supportNotFound(this.db, actor, id, correlationId, 'SUPPORT_STATUS_DENIED')
          : out;
      } catch (err) {
        const code = (err as { code?: unknown })?.code;
        if (err instanceof CanonicalApiException) throw err;
        if (code !== 'P2002' && !isDeadlockOrSerializationError(err)) throw err;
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

  private async changeIn(
    tx: Tx,
    actor: ActorContext,
    id: string,
    body: unknown,
    correlationId: string
  ) {
    // D-A3-2 order: actor and session, body, ticket lock, replay, version, transition, window.
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    await assertLiveSession(tx, actor);
    const merchant_id = actor.merchantId;
    if (
      !merchant_id ||
      actorSnapshot.role === 'PLATFORM_ADMIN' ||
      !permSet.has('support:request_transition')
    )
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN_PERMISSION_REQUIRED',
        'Bạn không có quyền đổi trạng thái yêu cầu hỗ trợ'
      );
    const input = statusInput(body);
    if (!isUuid(id)) return MISSING;
    const [ticket] = await tx.$queryRaw<Ticket[]>`
      SELECT status::text AS status, version, resolved_at FROM support_requests
      WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
    if (!ticket) return MISSING;

    const receipt = {
      request_id: id,
      author_id: actor.userId,
      idempotency_key: reopenKey(input.version),
    };
    const prior = await tx.supportReply.findUnique({
      where: { request_id_author_id_idempotency_key: receipt },
      select: { id: true, request_hash: true },
    });
    if (prior && prior.request_hash !== input.request_hash)
      conflict('IDEMPOTENCY_CONFLICT', 'Phiên bản này đã được mở lại với lý do khác');
    // D-A3-5: the stored reopen reply proves the first call; answer with its original outcome.
    if (prior) return this.outcome(id, input.version, prior.id);

    if (ticket.version !== input.version)
      conflict('CONCURRENT_MODIFICATION', 'Yêu cầu hỗ trợ đã thay đổi. Hãy tải lại rồi thử lại.');
    if (input.status !== 'OPEN' || ticket.status !== 'RESOLVED')
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_STATUS_TRANSITION',
        'Không thể chuyển yêu cầu hỗ trợ sang trạng thái này'
      );
    if (!reopenWindowOpen(ticket.resolved_at, this.now()))
      conflict('SUPPORT_REOPEN_WINDOW_EXPIRED', 'Đã quá 14 ngày kể từ khi yêu cầu được giải quyết');

    const reply = await tx.supportReply.create({
      data: {
        merchant_id,
        ...receipt,
        author_role: 'SHOP',
        message: input.reason,
        request_hash: input.request_hash,
      },
      select: { id: true },
    });
    await tx.supportRequest.update({
      where: { merchant_id_id: { merchant_id, id } },
      data: { status: 'OPEN', version: { increment: 1 }, resolved_at: null },
    });
    // The reason can hold bank details or addresses: audit only structured event facts.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'SUPPORT_STATUS_TRANSITION',
        entity_type: 'SupportRequest',
        entity_id: id,
        old_value: { status: ticket.status, version: ticket.version },
        new_value: {
          status: 'OPEN',
          version: ticket.version + 1,
          reply_id: reply.id,
          correlation_id: correlationId,
        },
      },
    });
    return this.outcome(id, input.version, reply.id);
  }

  private outcome(id: string, version: number, reply_id: string) {
    return {
      data: { id, status: 'OPEN' as const, version: version + 1, resolved_at: null, reply_id },
    };
  }
}
