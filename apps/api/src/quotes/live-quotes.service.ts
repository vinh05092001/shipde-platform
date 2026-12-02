import { HttpException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  CARRIER_QUOTE_CLIENT,
  type CarrierQuoteClient,
  type QuoteAccount,
} from './carrier-quote-client';
import { fanOutQuotes, type FanoutLimits } from './quote-fanout';
import { MAX_ACCOUNTS, type LiveQuoteRequest } from './quote-input';

export const QUOTE_PERMISSION = 'shipment:quote_carrier';
export const FANOUT_LIMITS = Symbol('FANOUT_LIMITS');

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền báo giá trong phạm vi này');
}

/** D3: the budget ran out before any carrier could be asked; the caller may retry at once. */
const budgetSpent = () =>
  new CanonicalApiException(
    503,
    'QUOTE_BUDGET_EXHAUSTED',
    'Hết thời gian báo giá trước khi hỏi hãng vận chuyển',
    true
  );

/** Prisma's interactive-transaction error: timed out, or no connection within maxWait. */
const TX_EXPIRED = 'P2028';

/**
 * Splits the time left so maxWait + timeout <= left: Prisma itself gives up waiting for a
 * connection, or rolls the transaction back and frees the connection, by the response deadline.
 */
export function txBudget(left: number): { maxWait: number; timeout: number } {
  const maxWait = Math.max(1, Math.min(Math.floor(left / 4), 1000));
  return { maxWait, timeout: left - maxWait };
}

/** FEAT-QTE-01 A1: one live quote request, fanned out to every eligible in-scope account. */
@Injectable()
export class LiveQuotesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CARRIER_QUOTE_CLIENT) private readonly client: CarrierQuoteClient,
    @Inject(FANOUT_LIMITS) private readonly limits: FanoutLimits
  ) {}

  /**
   * Time left of the budget that started at `receivedAt`, the request's receipt (D3). Guard time
   * counts: once nothing is left the answer is 503 QUOTE_BUDGET_EXHAUSTED and no further work starts.
   */
  remaining(receivedAt: number): number {
    const left = receivedAt + this.limits.budgetMs - Date.now();
    if (left < 2) throw budgetSpent();
    return left;
  }

  /**
   * A transaction failure is budget exhaustion when Prisma reports the expired transaction (P2028)
   * or the budget is gone by the time the error arrives, even when a lower layer (RbacService)
   * wrapped it as SERVICE_UNAVAILABLE. A 4xx authorization outcome always keeps its own status.
   */
  private expired(err: unknown, receivedAt: number): boolean {
    if (err instanceof HttpException && err.getStatus() < 500) return false;
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === TX_EXPIRED) return true;
    return receivedAt + this.limits.budgetMs - Date.now() <= 0;
  }

  /**
   * The eligibility read gets only the budget left; if it runs out before or during the read the
   * answer is 503 QUOTE_BUDGET_EXHAUSTED and no carrier is asked. Budget spent after the read gives
   * TIMEOUT per account.
   */
  async quote(actor: ActorContext, request: LiveQuoteRequest, receivedAt: number) {
    // D5: permissions, grants and rows come from one snapshot; the transaction closes before any
    // carrier is asked, so slow carriers never hold a database connection.
    const rows = await this.db
      .$transaction((tx) => this.eligible(tx, actor, request), {
        isolationLevel: 'RepeatableRead',
        ...txBudget(this.remaining(receivedAt)),
      })
      .catch((err: unknown) => {
        throw this.expired(err, receivedAt) ? budgetSpent() : err;
      });
    const accounts = rows.slice(0, MAX_ACCOUNTS);
    const results = await fanOutQuotes(this.client, accounts, request, this.limits, receivedAt);
    return { results, truncated: rows.length > MAX_ACCOUNTS };
  }

  private async eligible(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    request: LiveQuoteRequest
  ): Promise<QuoteAccount[]> {
    const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
    const user = actor.userId
      ? await tx.user.findFirst({
          where: { id: actor.userId, merchant_id: actor.merchantId },
          select: {
            role: true,
            custom_role_id: true,
            store_scopes: true,
            warehouse_scopes: true,
            carrier_account_scopes: true,
          },
        })
      : null;
    if (!user || user.role === 'PLATFORM_ADMIN' || !permissions.has(QUOTE_PERMISSION)) forbidden();
    const { role, custom_role_id, ...scopes } = user;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
    return tx.carrierAccount.findMany({
      where: {
        AND: [
          {
            merchant_id: actor.merchantId,
            // D2: only connected ACTIVE accounts; legacy rows without an environment stay out.
            status: { equals: 'ACTIVE', mode: 'insensitive' },
            environment: { not: null },
            ...(request.account_ids && { id: { in: request.account_ids } }),
          },
          scope,
        ],
      },
      select: { id: true, merchant_id: true, carrier_code: true, environment: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: MAX_ACCOUNTS + 1,
    });
  }
}
