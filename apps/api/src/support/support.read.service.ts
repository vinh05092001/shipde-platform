import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { type SupportListQuery, isUuid } from './support.query';
import { auditCorrelationId } from '../audit/audit-correlation';

const summary = {
  id: true,
  merchant_id: true,
  creator_id: true,
  subject: true,
  status: true,
  version: true,
  context_type: true,
  context_id: true,
  created_at: true,
  updated_at: true,
  resolved_at: true,
} as const;

@Injectable()
export class SupportReadService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async list(actor: ActorContext, query: SupportListQuery) {
    const { status, context_type, limit, offset } = query;
    const data = await this.db.supportRequest.findMany({
      where: { merchant_id: actor.merchantId, status, context_type },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: offset,
      select: summary,
    });
    return { data };
  }

  async detail(actor: ActorContext, id: string, correlationId: string) {
    const data =
      isUuid(id) &&
      (await this.db.supportRequest.findFirst({
        where: { id, merchant_id: actor.merchantId },
        select: { ...summary, description: true },
      }));
    if (data) return { data };

    // Record lookup misses alike. Never fetch a foreign row to classify the denial.
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'SUPPORT_REQUEST_READ_DENIED',
        entity_type: 'SupportRequest',
        entity_id: isUuid(id) ? id : 'invalid-id',
        new_value: { correlation_id: auditCorrelationId(correlationId) },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy yêu cầu hỗ trợ'
    );
  }
}
