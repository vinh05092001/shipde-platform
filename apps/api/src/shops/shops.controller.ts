import {
  Controller,
  Get,
  Patch,
  Param,
  Body,
  Req,
  Res,
  HttpStatus,
  UseGuards,
  UseFilters,
  Inject,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { ShopsService } from './shops.service';
import { type UpdateShopProfileDto } from './shops.dto';
import { SessionGuard } from '../session/session.guard';
import { RbacSeedGuard, PermissionsGuard, RequirePermissions } from '../rbac/rbac.guard';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalPermissionCode } from '@shipde/contracts';
import { extractClientIp } from '../utils/ip.util';
import { CanonicalApiException } from '../auth/auth.service';

@Controller(['api/v1/shops', 'shops'])
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CanonicalExceptionFilter)
export class ShopsController {
  constructor(
    @Inject(ShopsService) private readonly shopsService: ShopsService,
    @Inject(RbacService) private readonly rbacService: RbacService
  ) {}

  private async resolveActor(req: any): Promise<ActorContext> {
    if (req.actorContext) {
      return req.actorContext;
    }
    const actor = await this.rbacService.resolveActorFromSession(req);
    req.actorContext = actor;
    return actor;
  }

  private async assertCanReadShopProfile(actor: ActorContext): Promise<void> {
    if (!actor.userId || !actor.merchantId) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Yêu cầu không xác định được danh tính cửa hàng',
        false,
        'Vui lòng đăng nhập lại'
      );
    }
    const permissions = await this.rbacService.getActorPermissions(actor, undefined, {
      tenantPinned: true,
    });
    if (
      !permissions.includes(CanonicalPermissionCode.IAM_SHOP_VIEW) &&
      !permissions.includes(CanonicalPermissionCode.IAM_SHOP_CONFIG)
    ) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Bạn không có quyền xem cấu hình cửa hàng',
        false,
        'Vui lòng liên hệ Chủ Shop để được cấp quyền'
      );
    }
  }

  /**
   * GET /api/v1/shops/profile (AC-ORG-01-01)
   */
  @Get('profile')
  async getProfile(@Req() req: Request, @Res() res: Response): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const actor = await this.resolveActor(req);
    await this.assertCanReadShopProfile(actor);
    const result = await this.shopsService.getShopProfile(actor.merchantId, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * PATCH /api/v1/shops/profile (AC-ORG-01-02..08)
   */
  @Patch('profile')
  @RequirePermissions('iam:shop_config')
  async updateProfile(
    @Body() dto: UpdateShopProfileDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const actor = await this.resolveActor(req);
    const result = await this.shopsService.updateShopProfile(
      actor.merchantId,
      actor,
      dto,
      clientIp,
      correlationId
    );
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * GET /api/v1/shops (AC-ORG-01-12)
   */
  @Get()
  async listShops(@Req() req: Request, @Res() res: Response): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const actor = await this.resolveActor(req);
    await this.assertCanReadShopProfile(actor);
    const result = await this.shopsService.listShops(actor.merchantId, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * GET /api/v1/shops/:id (AC-ORG-01-10)
   */
  @Get(':id')
  async getShopById(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const actor = await this.resolveActor(req);
    await this.assertCanReadShopProfile(actor);
    const result = await this.shopsService.getShopById(id, actor, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * PATCH /api/v1/shops/:id (AC-ORG-01-10)
   */
  @Patch(':id')
  @RequirePermissions('iam:shop_config')
  async updateShopById(
    @Param('id') id: string,
    @Body() dto: UpdateShopProfileDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const actor = await this.resolveActor(req);
    const result = await this.shopsService.updateShopById(id, actor, dto, clientIp, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }
}
