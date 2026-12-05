import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { ExceptionTaskFilter } from './exception-task.filter';
import { EXCEPTION_TASK_PERMISSION, ExceptionTasksService } from './exception-tasks.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-EXC-03 exception task workflow. Every route needs a shop session and the exception permission. */
@Controller('api/v1/exceptions')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ExceptionTaskFilter)
export class ExceptionTasksController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ExceptionTasksService) private readonly tasks: ExceptionTasksService
  ) {}

  /** A session without its own shop, or a platform operator, is refused before any shop read. */
  private async shopActor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @Post(':id/assignment')
  @HttpCode(200)
  @RequirePermissions(EXCEPTION_TASK_PERMISSION)
  async assign(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.tasks.assign(actor, id, body, cid));
  }
}
