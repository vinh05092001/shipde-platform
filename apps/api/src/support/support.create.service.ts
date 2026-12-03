import { createHash } from 'node:crypto';
import { Injectable, Inject } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { DraftsService } from '../drafts/drafts.service';
import { draftForm } from '../drafts/drafts.forms';
import { ticketInput, createKey, draftClaim } from './support.create.dto';
import { auditCorrelationId } from '../audit/audit-correlation';

type Ticket = ReturnType<typeof ticketInput>;
async function checkContext(tx: Prisma.TransactionClient, merchant_id: string, ticket: Ticket) {
  if (!ticket.context_id) return;
  const scope = { where: { id: ticket.context_id, merchant_id }, select: { id: true } };
  const readers = {
    ORDER: () => tx.order.findFirst(scope),
    SHIPMENT: () => tx.shipment.findFirst(scope),
    STATEMENT: () => tx.carrierStatement.findFirst(scope),
    CLAIM: () => tx.claim.findFirst(scope),
    DISCREPANCY: () => tx.discrepancy.findFirst(scope),
  };
  if (ticket.context_type === 'NONE' || !(await readers[ticket.context_type]())) {
    throw new CanonicalApiException(
      400,
      'INVALID_CONTEXT_ENTITY',
      'Không tìm thấy đối tượng liên quan của cửa hàng'
    );
  }
}

@Injectable()
export class SupportCreateService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(DraftsService) private readonly drafts: DraftsService
  ) {}

  async create(actor: ActorContext, body: unknown, key: unknown, correlationId: string) {
    const idempotency_key = createKey(key);
    const ticket = ticketInput(body);
    const claim = draftClaim(body);
    const request_hash = createHash('sha256')
      .update(JSON.stringify(body, Object.keys(body as object).sort()))
      .digest('hex');
    const merchant_id = actor.merchantId;
    if (!merchant_id || !actor.sessionId)
      throw new CanonicalApiException(403, 'FORBIDDEN_PERMISSION_REQUIRED', 'Cần phiên cửa hàng');
    return this.db.extended.$transaction(
      async (tx: Prisma.TransactionClient) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchant_id}::uuid FOR NO KEY UPDATE`;
        const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has('support:request_create')) {
          throw new CanonicalApiException(
            403,
            'FORBIDDEN_PERMISSION_REQUIRED',
            'Bạn không có quyền tạo yêu cầu hỗ trợ'
          );
        }
        const where = { merchant_id_idempotency_key: { merchant_id, idempotency_key } };
        const cached = await tx.supportCreateReplay.findUnique({ where });
        if (cached && cached.expires_at.getTime() > Date.now()) {
          if (cached.request_hash !== request_hash) {
            throw new CanonicalApiException(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Khóa đã được dùng cho nội dung khác'
            );
          }
          return { data: { id: cached.request_id } };
        }
        await checkContext(tx, merchant_id, ticket);
        const data = await tx.supportRequest.create({
          data: { ...ticket, merchant_id, creator_id: actor.userId },
          select: { id: true },
        });
        // Ticket text can contain bank details and addresses. Audit only structured event facts.
        await tx.auditLog.create({
          data: {
            merchant_id,
            user_id: actor.userId,
            actor: actor.userId,
            action: 'SUPPORT_REQUEST_CREATE',
            entity_type: 'SupportRequest',
            entity_id: data.id,
            new_value: redactSensitiveData({
              correlation_id: auditCorrelationId(correlationId),
              status: 'OPEN',
              context_type: ticket.context_type,
            }) as Prisma.InputJsonObject,
          },
        });
        const replay = {
          request_id: data.id,
          request_hash,
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        };
        await tx.supportCreateReplay.upsert({
          where,
          create: { merchant_id, idempotency_key, ...replay },
          update: replay,
        });
        // FEAT-COM-08 D8: only the create that makes the ticket discards its draft; a replay
        // (answered above) never does, so it cannot erase a draft started after the ticket.
        if (claim) {
          const form = draftForm('support_request');
          await this.drafts.discardSubmitted(tx, actor, form, claim, correlationId);
        }
        return { data };
      },
      { isolationLevel: 'ReadCommitted' }
    );
  }
}
