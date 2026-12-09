import { Injectable, Inject } from '@nestjs/common';
import type { PaymentIntent, Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { isUuid } from '../orders/order-input';
import { orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { assertLiveSession, BILLING_PERMISSION, type BillingActor } from './billing.service';
import {
  assertRenewalOpen,
  bankConfig,
  graceDays,
  paymentCode,
  priceTotal,
  subscriptionStatus,
} from './renewal-rules';

export type Tx = Prisma.TransactionClient;
export function invalid(): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Dữ liệu thanh toán không hợp lệ');
}
export function missing(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy thông tin thanh toán');
}
export function conflict(): never {
  throw new CanonicalApiException(
    409,
    'CONFLICT',
    'Giao dịch hoặc yêu cầu thanh toán không còn phù hợp'
  );
}
export async function lockShop(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
}
const available = (now: Date) => ({
  effective_from: { lte: now },
  OR: [{ effective_to: null }, { effective_to: { gt: now } }],
});
function intentView(row: PaymentIntent) {
  const status = row.status === 'PENDING' && row.expires_at <= new Date() ? 'EXPIRED' : row.status;
  const { id, payment_code, amount_vnd, expires_at, paid_at } = row;
  let bank = null;
  if (status === 'PENDING') {
    const config = bankConfig();
    const query = new URLSearchParams({
      amount: String(amount_vnd),
      addInfo: payment_code,
      accountName: config.name,
    });
    bank = {
      ...config,
      qr_url: `https://img.vietqr.io/image/${config.bin}-${config.account}-compact2.png?${query}`,
    };
  }
  return { id, payment_code, amount_vnd, expires_at, paid_at, status, bank };
}

@Injectable()
export class RenewalService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private shop<T>(actor: BillingActor, write: boolean, run: (tx: Tx, id: string) => Promise<T>) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = write
          ? (await this.rbac.lockAndAuthorizeActor(tx, actor, [BILLING_PERMISSION])).permSet
          : await readActorPermissions(tx, this.rbac, actor);
        await assertLiveSession(tx, actor);
        const user = await tx.user.findFirst({
          where: { id: actor.userId, merchant_id: actor.merchantId },
          select: { role: true, custom_role_id: true },
        });
        if (!(user?.role === 'OWNER' && !user.custom_role_id)) {
          const scopes = await orderScopes(
            tx,
            { ...actor, role: user?.role, customRoleId: user?.custom_role_id ?? undefined },
            permissions
          );
          if (
            !user ||
            user.role === 'PLATFORM_ADMIN' ||
            !permissions.has(BILLING_PERMISSION) ||
            !scopes.branches.all ||
            !scopes.warehouses.all
          )
            throw new CanonicalApiException(
              403,
              'FORBIDDEN',
              'Cần quyền thanh toán trên toàn cửa hàng'
            );
        }
        return run(tx, actor.merchantId);
      },
      {
        isolationLevel: write ? 'ReadCommitted' : 'RepeatableRead',
        maxWait: 10_000,
        timeout: 15_000,
      }
    );
  }

  plans(actor: BillingActor) {
    assertRenewalOpen();
    return this.shop(actor, false, async (tx) =>
      (
        await tx.planPrice.findMany({
          where: available(new Date()),
          include: { plan: true },
          orderBy: [{ plan_id: 'asc' }, { term_months: 'asc' }],
          take: 200,
        })
      ).map((p) => ({
        id: p.id,
        plan_name: p.plan.name,
        term_months: p.term_months,
        net_vnd: p.net_vnd,
        vat_treatment: p.vat_treatment,
        amount_vnd: priceTotal(p.net_vnd, p.vat_treatment),
      }))
    );
  }

  subscription(actor: BillingActor) {
    return this.shop(actor, false, async (tx, merchant_id) => {
      const row = await tx.shopSubscription.findUnique({
        where: { merchant_id },
        include: { plan: true },
      });
      const now = new Date();
      // The subscription tail can be several prepaid terms ahead of the plan in use today.
      const active =
        row && row.period_start > now
          ? await tx.paymentIntent.findFirst({
              where: {
                merchant_id,
                status: 'PAID',
                period_start: { lte: now },
                period_end: { gt: now },
              },
              include: { price: { include: { plan: true } } },
            })
          : null;
      const history = await tx.paymentIntent.findMany({
        where: { merchant_id, status: 'PAID' },
        orderBy: { paid_at: 'desc' },
        take: 50,
        select: { id: true, payment_code: true, paid_at: true, amount_vnd: true },
      });
      const pending = await tx.paymentIntent.findFirst({
        where: { merchant_id, status: 'PENDING', expires_at: { gt: new Date() } },
        orderBy: { created_at: 'desc' },
      });
      return {
        current: row && {
          plan_name: active?.price.plan.name ?? row.plan.name,
          period_start: active?.period_start ?? row.period_start,
          period_end: active?.period_end ?? row.period_end,
          paid_through: row.period_end,
          status: subscriptionStatus(row.period_end, new Date(), graceDays()),
        },
        history,
        pending: pending && intentView(pending),
      };
    });
  }

  intent(actor: BillingActor, id: string) {
    return this.shop(actor, false, async (tx, merchant_id) => {
      if (!isUuid(id)) return missing();
      const row = await tx.paymentIntent.findFirst({ where: { merchant_id, id } });
      return intentView(row ?? missing());
    });
  }

  create(actor: BillingActor, body: Record<string, unknown> | null) {
    assertRenewalOpen();
    return this.shop(actor, true, async (tx, merchant_id) => {
      if (typeof body?.price_id !== 'string' || Object.keys(body).length !== 1) return invalid();
      await lockShop(tx, merchant_id);
      const now = new Date();
      const price = await tx.planPrice.findFirst({
        where: { id: body.price_id, ...available(now) },
      });
      if (!price) return conflict();
      const open = await tx.paymentIntent.findFirst({
        where: { merchant_id, price_id: price.id, status: 'PENDING', expires_at: { gt: now } },
      });
      if (open) return intentView(open);
      const quote = {
        merchant_id,
        price_id: price.id,
        amount_vnd: priceTotal(price.net_vnd, price.vat_treatment),
        expires_at: new Date(+now + 30 * 60000),
      };
      for (let attempt = 0; attempt < 3; attempt++) {
        const [row] = await tx.paymentIntent.createManyAndReturn({
          data: { ...quote, payment_code: paymentCode() },
          skipDuplicates: true,
        });
        if (row) return intentView(row);
      }
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa cấp được mã thanh toán',
        true
      );
    });
  }
}
