import { createHash } from 'node:crypto';
import {
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { normalizeCorrelationId } from '@shipde/config';
import type { components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { ORDER_CREATE } from '../orders/order-scope';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { csvBodyError, type CsvBody } from './source-order-body-reader';
import { profileSourceOrders } from './source-order-profile';

type ProfileEnvelope = components['schemas']['SourceOrderImportProfileEnvelope'];

type ShopRequest = {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
  sourceOrderCsv?: CsvBody;
};

/**
 * FEAT-IMP-03 source-order file import. A1 profiles a file against the canonical template and
 * returns its quality metrics; nothing is stored, so no shop data is read or written (D1, D2).
 */
@Controller('api/v1/imports/source-orders')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class SourceOrderImportsController {
  constructor(@Inject(RbacService) private readonly rbac: RbacService) {}

  @Post('profile')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(ORDER_CREATE)
  async profile(@Req() req: ShopRequest): Promise<ProfileEnvelope> {
    // A shop session first: a session without its own shop, or a platform admin, is refused
    // before the file is looked at.
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    // Only now is the body's own problem, if any, answered (D2, D7).
    const csv = req.sourceOrderCsv ?? { problem: 'not_csv' as const };
    if (csv.problem) throw csvBodyError(csv.problem);
    const profile = profileSourceOrders(csv.text);
    return {
      data: {
        file_sha256: createHash('sha256').update(csv.bytes).digest('hex'),
        file_bytes: csv.bytes.length,
        ...profile,
      },
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
  }
}
