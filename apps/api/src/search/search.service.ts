import { Injectable, HttpStatus, Inject } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/tenant-context';
import { RbacService } from '../rbac/rbac.service';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SearchQueryDto, validateSearchQueryDto, ParsedSearchQuery } from './search.dto';
import { SearchEntityType, SearchResultItem, SearchResponse } from '@shipde/contracts';
import { isActiveStatus } from '@shipde/contracts';
import { maskIdentifier } from '../invitations/invitations.service';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { PII_UNMASK } from '../orders/order-view';

export interface ActorScopeFilter {
  hasUniversalAccess: boolean;
  storeScopes: string[];
  warehouseScopes: string[];
}

export function formatVnd(amount: bigint | number | null | undefined): string {
  if (amount === null || amount === undefined) return '0 ₫';
  const val = typeof amount === 'bigint' ? Number(amount) : amount;
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val);
}

@Injectable()
export class SearchService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbacService: RbacService
  ) {}

  private hashIp(ip: string): string {
    return createHash('sha256')
      .update(ip || '127.0.0.1')
      .digest('hex');
  }

  async resolveActorScopes(actor: ActorContext): Promise<ActorScopeFilter> {
    if (!actor.userId || !actor.merchantId) {
      return { hasUniversalAccess: false, storeScopes: [], warehouseScopes: [] };
    }

    const user = await this.prisma.user.findFirst({
      where: { id: actor.userId, merchant_id: actor.merchantId },
      select: { status: true, store_scopes: true, warehouse_scopes: true },
    });

    if (!user || !isActiveStatus(user.status)) {
      return { hasUniversalAccess: false, storeScopes: [], warehouseScopes: [] };
    }

    const storeScopes = user.store_scopes || [];
    const warehouseScopes = user.warehouse_scopes || [];

    const hasUniversalAccess = await this.rbacService.actorHasPermissions(actor, [
      'search:tenant_wide',
    ]);

    return {
      hasUniversalAccess,
      storeScopes,
      warehouseScopes,
    };
  }

  buildScopePredicate(scopes: ActorScopeFilter): Record<string, any> | null {
    if (scopes.hasUniversalAccess) {
      return null;
    }

    const hasStoreWildcard = scopes.storeScopes.includes('*');
    const hasWarehouseWildcard = scopes.warehouseScopes.includes('*');

    // Every present resource dimension must be authorized. Unknown dimensions
    // cannot establish access, even when a user has a wildcard in one domain.
    return {
      AND: [
        { OR: [{ branch_id: { not: null } }, { warehouse_id: { not: null } }] },
        ...(hasStoreWildcard
          ? []
          : [{ OR: [{ branch_id: null }, { branch_id: { in: scopes.storeScopes } }] }]),
        ...(hasWarehouseWildcard
          ? []
          : [{ OR: [{ warehouse_id: null }, { warehouse_id: { in: scopes.warehouseScopes } }] }]),
      ],
    };
  }

  async search(
    actor: ActorContext,
    queryDto: SearchQueryDto,
    clientIp: string,
    correlationId: string
  ): Promise<SearchResponse> {
    if (!actor || !actor.merchantId) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHORIZED',
        'Phiên đăng nhập không hợp lệ hoặc thiếu thông tin tổ chức'
      );
    }

    const { errors, parsed } = validateSearchQueryDto(queryDto);
    if (errors.length > 0 || !parsed) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Thông tin tìm kiếm không hợp lệ',
        false,
        'Vui lòng kiểm tra lại tham số tìm kiếm',
        errors
      );
    }

    const { q, type, limit } = parsed;

    // Check RBAC permissions for reconciliation & PII access
    const canAccessRecon =
      (await this.rbacService.actorHasPermissions(actor, ['reconciliation:view_contract_rates'])) ||
      (await this.rbacService.actorHasPermissions(actor, ['reconciliation:run_review_audit']));

    const canUnmaskPii = await this.rbacService.actorHasPermissions(actor, [PII_UNMASK]);

    // Reject unauthorized explicit requests for reconciliation types
    if (
      (type === SearchEntityType.BATCH || type === SearchEntityType.TRANSACTION) &&
      !canAccessRecon
    ) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Bạn không có quyền truy cập dữ liệu đối soát',
        false,
        'Vui lòng liên hệ Chủ Shop để được cấp quyền'
      );
    }

    // Resolve FEAT-RBAC-02 branch and warehouse scopes server-side
    const actorScopes = await this.resolveActorScopes(actor);
    const scopePredicate = this.buildScopePredicate(actorScopes);

    const items: SearchResultItem[] = [];
    const matchedTypes = new Set<string>();

    const shouldQueryOrders = type === SearchEntityType.ALL || type === SearchEntityType.ORDER;
    const shouldQueryWaybills = type === SearchEntityType.ALL || type === SearchEntityType.WAYBILL;
    const shouldQueryBatches =
      (type === SearchEntityType.ALL && canAccessRecon) || type === SearchEntityType.BATCH;
    const shouldQueryCases = type === SearchEntityType.ALL || type === SearchEntityType.CASE;
    const shouldQueryTransactions =
      (type === SearchEntityType.ALL && canAccessRecon) || type === SearchEntityType.TRANSACTION;

    // 1. Orders Aggregate
    if (shouldQueryOrders) {
      const orderMatches: Prisma.OrderWhereInput[] = [
        { order_code: { contains: q, mode: 'insensitive' } },
      ];
      // A match on recipient contact data requires the same permission as an unmasked phone.
      if (canUnmaskPii) {
        orderMatches.push(
          { recipient_name: { contains: q, mode: 'insensitive' } },
          { recipient_phone: { contains: q } }
        );
      }
      const whereOrder: Prisma.OrderWhereInput = {
        merchant_id: actor.merchantId,
        OR: orderMatches,
      };
      if (scopePredicate) {
        whereOrder.AND = [scopePredicate];
      }

      const orders = await runWithTenant(actor.merchantId, async () => {
        // Await the lazy Prisma operation before leaving the tenant context.
        const matches = await this.prisma.extended.order.findMany({
          where: whereOrder,
          take: limit,
          orderBy: { created_at: 'desc' },
        });
        return matches;
      });

      for (const ord of orders) {
        const phoneDisplay = canUnmaskPii
          ? ord.recipient_phone
          : maskIdentifier(ord.recipient_phone);

        items.push({
          id: ord.id,
          type: 'ORDER',
          title: `Đơn hàng ${ord.order_code}`,
          subtitle: `Khách hàng: ${ord.recipient_name} | SĐT: ${phoneDisplay}`,
          code: ord.order_code,
          status: ord.source_type ? ord.source_type.toUpperCase() : 'PANCAKE',
          url: `/orders/${ord.id}`,
          metadata: {
            order_code: ord.order_code,
            recipient_name: ord.recipient_name,
            recipient_phone: phoneDisplay,
            source_type: ord.source_type,
            cod_amount: ord.cod_amount ? ord.cod_amount.toString() : '0',
          },
        });
        matchedTypes.add('ORDER');
      }
    }

    // 2. Waybills / Shipments Aggregate
    if (shouldQueryWaybills) {
      const whereShipment: any = {
        merchant_id: actor.merchantId,
        OR: [
          { tracking_code: { contains: q, mode: 'insensitive' } },
          { order_code: { contains: q, mode: 'insensitive' } },
        ],
      };
      if (scopePredicate) {
        whereShipment.AND = [scopePredicate];
      }

      const shipments = await this.prisma.shipment.findMany({
        where: whereShipment,
        take: limit,
        orderBy: { created_at: 'desc' },
      });

      for (const ship of shipments) {
        items.push({
          id: ship.id,
          type: 'WAYBILL',
          title: `Vận đơn ${ship.tracking_code} (${ship.carrier_code})`,
          subtitle: `Đơn gốc: ${ship.order_code} | Trạng thái: ${ship.current_status}`,
          code: ship.tracking_code,
          status: ship.current_status,
          url: `/shipments/${ship.id}/tracking`,
          metadata: {
            tracking_code: ship.tracking_code,
            order_code: ship.order_code,
            carrier_code: ship.carrier_code,
            current_status: ship.current_status,
          },
        });
        matchedTypes.add('WAYBILL');
      }
    }

    // 3. Batches / Carrier Statements Aggregate (Reconciliation)
    if (shouldQueryBatches) {
      const whereStatement: any = {
        merchant_id: actor.merchantId,
        OR: [
          { checksum: { contains: q, mode: 'insensitive' } },
          { status: { contains: q, mode: 'insensitive' } },
        ],
      };
      if (scopePredicate) {
        whereStatement.AND = [scopePredicate];
      }

      const statements = await this.prisma.carrierStatement.findMany({
        where: whereStatement,
        take: limit,
        orderBy: { created_at: 'desc' },
      });

      for (const stmt of statements) {
        const periodStr = `${stmt.period_start.toISOString().slice(0, 10)} - ${stmt.period_end.toISOString().slice(0, 10)}`;
        items.push({
          id: stmt.id,
          type: 'BATCH',
          title: `Bảng kê đối soát ${stmt.id.slice(0, 8)}...`,
          subtitle: `Kỳ: ${periodStr} | Trạng thái: ${stmt.status}`,
          code: stmt.checksum ? stmt.checksum.slice(0, 16) : stmt.id,
          status: stmt.status,
          url: `/reconciliation/statements/${stmt.id}`,
          metadata: {
            statement_id: stmt.id,
            status: stmt.status,
            total_rows: stmt.total_rows,
            checksum: stmt.checksum,
          },
        });
        matchedTypes.add('BATCH');
      }
    }

    // 4. Cases Aggregate (Exceptions and Claims)
    if (shouldQueryCases) {
      const whereException: any = {
        merchant_id: actor.merchantId,
        OR: [
          { tracking_code: { contains: q, mode: 'insensitive' } },
          { carrier_raw_reason: { contains: q, mode: 'insensitive' } },
          { standard_reason: { contains: q, mode: 'insensitive' } },
        ],
      };
      if (scopePredicate) {
        whereException.AND = [scopePredicate];
      }

      const exceptions = await this.prisma.exceptionCase.findMany({
        where: whereException,
        take: limit,
        orderBy: { created_at: 'desc' },
      });

      for (const exc of exceptions) {
        items.push({
          id: exc.id,
          type: 'CASE',
          title: `Ngoại lệ giao hàng (${exc.exception_type})`,
          subtitle: `Vận đơn: ${exc.tracking_code} | Trạng thái: ${exc.status}`,
          code: exc.tracking_code,
          status: exc.status,
          url: `/exceptions/${exc.id}/assignment`,
          metadata: {
            case_kind: 'EXCEPTION',
            tracking_code: exc.tracking_code,
            exception_type: exc.exception_type,
            status: exc.status,
          },
        });
        matchedTypes.add('CASE');
      }

      const whereClaim: any = {
        merchant_id: actor.merchantId,
        OR: [
          { carrier_ticket: { contains: q, mode: 'insensitive' } },
          { claim_type: { contains: q, mode: 'insensitive' } },
        ],
      };
      if (scopePredicate) {
        whereClaim.AND = [scopePredicate];
      }

      const claims = await this.prisma.claim.findMany({
        where: whereClaim,
        take: limit,
        orderBy: { created_at: 'desc' },
      });

      for (const clm of claims) {
        items.push({
          id: clm.id,
          type: 'CASE',
          title: `Hồ sơ khiếu nại (${clm.claim_type})`,
          subtitle: `Ticket: ${clm.carrier_ticket || 'Chưa có'} | Trạng thái: ${clm.status}`,
          code: clm.carrier_ticket || clm.id,
          status: clm.status,
          url: `/claims/cases/${clm.id}`,
          metadata: {
            case_kind: 'CLAIM',
            claim_type: clm.claim_type,
            carrier_ticket: clm.carrier_ticket,
            status: clm.status,
          },
        });
        matchedTypes.add('CASE');
      }
    }

    // 5. Transactions / Discrepancies Aggregate (Reconciliation)
    if (shouldQueryTransactions) {
      const whereDiscrepancy: any = {
        merchant_id: actor.merchantId,
        OR: [{ tracking_code: { contains: q, mode: 'insensitive' } }],
      };
      if (scopePredicate) {
        whereDiscrepancy.AND = [scopePredicate];
      }

      const discrepancies = await this.prisma.discrepancy.findMany({
        where: whereDiscrepancy,
        take: limit,
        orderBy: { created_at: 'desc' },
      });

      for (const disc of discrepancies) {
        items.push({
          id: disc.id,
          type: 'TRANSACTION',
          title: `Giao dịch lệch đối soát (${disc.type})`,
          subtitle: `Vận đơn: ${disc.tracking_code} | Số tiền lệch: ${formatVnd(disc.amount)} | Trạng thái: ${disc.status}`,
          code: disc.tracking_code,
          status: disc.status,
          url: `/reconciliation/findings/${disc.id}`,
          metadata: {
            tracking_code: disc.tracking_code,
            discrepancy_type: disc.type,
            amount: disc.amount ? disc.amount.toString() : '0',
            status: disc.status,
          },
        });
        matchedTypes.add('TRANSACTION');
      }
    }

    const totalFound = items.length;
    // Truncate combined items to overall requested limit
    const finalItems = items.slice(0, limit);

    // BR-COM-05: Free-text terms can contain PII. Audit only the search activity.
    try {
      await this.prisma.auditLog.create({
        data: {
          merchant_id: actor.merchantId,
          user_id: actor.userId,
          actor: actor.role || actor.userId || 'MERCHANT_USER',
          action: 'GLOBAL_SEARCH_QUERY',
          entity_type: 'search',
          entity_id: actor.merchantId,
          new_value: {
            filter_type: type,
            limit,
            total_results: totalFound,
            matched_types: Array.from(matchedTypes),
          },
          reason: auditCorrelationReason(correlationId),
          ip_address: this.hashIp(clientIp),
        },
      });
    } catch (auditErr: any) {
      if (auditErr instanceof CanonicalApiException) {
        throw auditErr;
      }
      throw new CanonicalApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'INTERNAL_SERVER_ERROR',
        'Không thể lưu nhật ký kiểm toán cho truy vấn tìm kiếm',
        true,
        'Vui lòng thử lại sau giây lát'
      );
    }

    return {
      success: true,
      data: {
        query: q,
        total: totalFound,
        items: finalItems,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }
}
