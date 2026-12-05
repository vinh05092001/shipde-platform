import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { savedViewList } from './saved-view.policies';
import { SavedViewsExceptionFilter } from './saved-views.filter';
import { SavedViewsService } from './saved-views.service';

type ShopSession = Request & {
  userId?: string;
  merchantId?: string;
  sessionId?: string;
  correlationId?: string;
};

/** Private, uncached JSON written with `end`, so Express adds no ETag and never answers 304. */
function send(res: Response, status: number, body?: object) {
  res.status(status).setHeader('Cache-Control', 'private, no-store');
  if (body === undefined) return void res.end();
  res.setHeader('Content-Type', 'application/json; charset=utf-8').end(JSON.stringify(body));
}

/**
 * FEAT-COM-02 A2 (D13): save, list, apply and delete the caller's own views of a list. The tenant and
 * user come only from the session; the list key resolves through the saved view registry (D14).
 * Every route checks in this order (D16): session/shop binding (403), list key, view id, body (404/400).
 */
@Controller('api/v1/lists/:listKey/views')
@UseGuards(SessionGuard, RbacSeedGuard)
@UseFilters(SavedViewsExceptionFilter)
export class SavedViewsController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(SavedViewsService) private readonly views: SavedViewsService
  ) {}

  private async context(
    req: ShopSession,
    listKey: string,
    actor: Awaited<ReturnType<RbacService['resolveActorFromSession']>>
  ) {
    const list = savedViewList(listKey);
    if (list.readPermissions) {
      const allowed = await this.rbac.getActorPermissions(actor, undefined, { tenantPinned: true });
      if (!list.readPermissions.some((permission) => allowed.includes(permission))) {
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem danh sách này');
      }
    }
    return { list, correlation_id: normalizeCorrelationId(req.correlationId) };
  }

  /**
   * D16: the session itself must be bound to the actor's shop. `resolveActorFromSession` returns the
   * user's CURRENT shop and skips the comparison when the session has none, so a shopless session
   * (e.g. a platform session issued before the user joined a shop) is refused here, before any read.
   */
  private async actor(req: ShopSession) {
    const actor = await this.rbac.resolveActorFromSession(req);
    if (!req.merchantId || req.merchantId !== actor.merchantId) {
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Cần phiên làm việc của người dùng cửa hàng'
      );
    }
    return actor;
  }

  @Get()
  async list(@Req() req: ShopSession, @Res() res: Response, @Param('listKey') listKey: string) {
    const actor = await this.actor(req);
    const { list, correlation_id } = await this.context(req, listKey, actor);
    send(res, 200, { data: await this.views.list(actor, list), meta: { correlation_id } });
  }

  @Post()
  async create(
    @Req() req: ShopSession,
    @Res() res: Response,
    @Param('listKey') listKey: string,
    @Body() body: unknown
  ) {
    const actor = await this.actor(req);
    const { list, correlation_id } = await this.context(req, listKey, actor);
    const data = await this.views.create(actor, list, body, correlation_id);
    send(res, 201, { data, meta: { correlation_id } });
  }

  @Get(':viewId')
  async apply(
    @Req() req: ShopSession,
    @Res() res: Response,
    @Param('listKey') listKey: string,
    @Param('viewId') viewId: string
  ) {
    const actor = await this.actor(req);
    const { list, correlation_id } = await this.context(req, listKey, actor);
    send(res, 200, { data: await this.views.apply(actor, list, viewId), meta: { correlation_id } });
  }

  @Delete(':viewId')
  async remove(
    @Req() req: ShopSession,
    @Res() res: Response,
    @Param('listKey') listKey: string,
    @Param('viewId') viewId: string
  ) {
    const actor = await this.actor(req);
    const { list, correlation_id } = await this.context(req, listKey, actor);
    await this.views.remove(actor, list, viewId, correlation_id);
    send(res, 204);
  }
}
