import { HttpException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { formatStructuredLog } from '@shipde/config';
import {
  CARRIER_ADDRESS_READER,
  type CarrierAddressReader,
} from '../carrier-address-mapping/carrier-address-gate';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  CARRIER_QUOTE_CLIENT,
  type CarrierQuoteClient,
  type QuoteAccount,
} from './carrier-quote-client';
import { quoteAddresses } from './quote-address';
import { fanOutQuotes, type FanoutLimits, type QuoteReceipt } from './quote-fanout';
import { MAX_ACCOUNTS, type LiveQuoteRequest } from './quote-input';
import { className, logCorrelationId } from './quotes-error.filter';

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

/** The eligibility read failed before its own timeout; the caller may retry. */
const unavailable = () =>
  new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Không thể tải tài khoản vận chuyển lúc này',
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
    @Inject(FANOUT_LIMITS) private readonly limits: FanoutLimits,
    @Inject(CARRIER_ADDRESS_READER) private readonly addressReader: CarrierAddressReader
  ) {}

  /**
   * Time left of the budget that started at `receivedAt`, the request's receipt (D3). Guard time
   * counts: once nothing is left (<= 0 ms) the answer is 503 QUOTE_BUDGET_EXHAUSTED and no further
   * work starts.
   */
  remaining(receivedAt: number): number {
    const left = receivedAt + this.limits.budgetMs - Date.now();
    if (left <= 0) throw budgetSpent();
    return left;
  }

  /**
   * A non-4xx failure of the eligibility transaction is budget exhaustion when Prisma's expired
   * transaction (P2028) is the error or anywhere in its `cause` chain, or when it arrives at or after
   * `expiresAt`: the earliest moment Prisma's own timeout can fire. That covers a P2028 that a lower
   * layer (RbacService) wrapped as SERVICE_UNAVAILABLE without a cause. A 4xx keeps its status.
   */
  private expired(err: unknown, expiresAt: number): boolean {
    if (err instanceof HttpException && err.getStatus() < 500) return false;
    if (Date.now() >= expiresAt) return true;
    const seen = new Set<unknown>();
    for (let e: unknown = err; e && typeof e === 'object' && !seen.has(e); e = (e as Error).cause) {
      seen.add(e);
      if ((e as { code?: unknown }).code === TX_EXPIRED) return true;
    }
    return false;
  }

  /**
   * The eligibility read gets only the budget left; if it runs out before or during the read the
   * answer is 503 QUOTE_BUDGET_EXHAUSTED and no carrier is asked. Budget spent after the read gives
   * TIMEOUT per account.
   */
  async quote<T = undefined>(
    actor: ActorContext,
    request: LiveQuoteRequest,
    receivedAt: number,
    correlationId?: string,
    // FEAT-SEL-03 D9: an extra read in the same snapshot, after the permission check and before any
    // carrier is asked; a 4xx it throws is answered as is.
    snapshot: (tx: Prisma.TransactionClient) => Promise<T> = async () => undefined as T
  ) {
    const left = this.remaining(receivedAt);
    if (left < 2) {
      // Too little for a 1 ms connection wait plus a 1 ms transaction: no database work starts, and
      // the 503 is sent once the budget is actually spent. Timers run on a monotonic clock and can
      // fire before Date.now() advances, so wait again until the deadline is really reached.
      const deadline = receivedAt + this.limits.budgetMs;
      for (let wait = left; wait > 0; wait = deadline - Date.now()) {
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      throw budgetSpent();
    }
    const { maxWait, timeout } = txBudget(left);
    // Prisma's timeout starts once the transaction opens, no earlier than now; so the transaction
    // cannot expire before now + timeout, which is also no later than the receipt deadline.
    const expiresAt = Date.now() + timeout;
    // D5: permissions, grants and rows come from one snapshot; the transaction closes before any
    // carrier is asked, so slow carriers never hold a database connection. FEAT-ADR-02 D10: the
    // same snapshot resolves both ends per carrier at the receipt instant, before any carrier call.
    const { rows, addresses, extra } = await this.db
      .$transaction(
        async (tx) => {
          const rows = await this.eligible(tx, actor, request);
          const extra = await snapshot(tx);
          const at = new Date(receivedAt);
          const read = this.addressReader;
          const accounts = rows.slice(0, MAX_ACCOUNTS);
          return { rows, extra, addresses: await quoteAddresses(read, tx, accounts, request, at) };
        },
        {
          isolationLevel: 'RepeatableRead',
          maxWait,
          timeout,
        }
      )
      .catch((err: unknown) => {
        if (this.expired(err, expiresAt)) throw budgetSpent();
        if (err instanceof HttpException) throw err;
        // Any other failure of the read (a Prisma or driver error) is the documented retryable 503;
        // only its class name is logged, never its message.
        console.error(
          formatStructuredLog({
            level: 'error',
            service: 'api',
            message: 'live quote eligibility read failed',
            correlationId: logCorrelationId(correlationId),
            metadata: { error: className(err) },
          })
        );
        throw unavailable();
      });
    const accounts = rows.slice(0, MAX_ACCOUNTS);
    const { client, limits } = this;
    const receipts = new Map<string, QuoteReceipt>();
    const results = await fanOutQuotes(
      client,
      accounts,
      request,
      limits,
      receivedAt,
      addresses,
      receipts
    );
    return { results, receipts, truncated: rows.length > MAX_ACCOUNTS, snapshot: extra };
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
