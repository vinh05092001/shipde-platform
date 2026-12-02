import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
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

/** Settles with `work`, or rejects with the budget error once `ms` pass, whichever comes first. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(budgetSpent()), ms);
  });
  work.catch(() => undefined); // a late rejection after the timer won is not unhandled
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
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
   * `receivedAt` is the request's receipt time, stamped before any guard ran (D3). The eligibility
   * read gets only the budget left: if it is already spent, or the read outlasts it, the answer is
   * 503 QUOTE_BUDGET_EXHAUSTED and no carrier is asked. Budget spent after the read gives TIMEOUT.
   */
  async quote(actor: ActorContext, request: LiveQuoteRequest, receivedAt: number) {
    const left = receivedAt + this.limits.budgetMs - Date.now();
    if (left <= 0) throw budgetSpent();
    // D5: permissions, grants and rows come from one snapshot; the transaction closes before any
    // carrier is asked, so slow carriers never hold a database connection. Prisma's own timeout
    // rolls the transaction back once the budget is gone.
    const rows = await within(
      this.db.$transaction((tx) => this.eligible(tx, actor, request), {
        isolationLevel: 'RepeatableRead',
        maxWait: left,
        timeout: left,
      }),
      left
    );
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
