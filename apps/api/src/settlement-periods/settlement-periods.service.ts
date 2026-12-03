import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type AuditPeriod } from '@prisma/client';
import type { SettlementPeriod } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { isUuid, type ListInput, type PeriodInput } from './period-input';

/**
 * D6: opening and reading periods is the RBAC matrix "Run/review audit" capability, evaluated inside
 * the actor's carrier-account and warehouse grants.
 */
export const PERIOD_PERMISSION = 'reconciliation:run_review_audit';

/** The session actor with its tenant resolved; platform sessions without a shop never get here. */
export type PeriodActor = ActorContext & { merchantId: string; userId: string };

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền quản lý kỳ đối soát');

const notFound = () =>
  new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy tài khoản hãng', false);

/**
 * D6: the actor's live grants as a carrier account row filter (FEAT-CAR-02 `accountScope`): the
 * owner sees every account, anyone else only accounts inside their account and warehouse scopes.
 */
export async function grantedAccounts(
  tx: Prisma.TransactionClient,
  actor: PeriodActor
): Promise<Prisma.CarrierAccountWhereInput> {
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: {
      role: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (!user || user.role === 'PLATFORM_ADMIN') throw forbidden();
  const { role, custom_role_id, ...scopes } = user;
  return accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** FEAT-BAT-03 D1: the statuses the CHECK constraint allows; any other value fails closed (503). */
const STATUSES: readonly SettlementPeriod['status'][] = ['OPEN', 'CLOSED'];

export function toPeriod(row: AuditPeriod): SettlementPeriod {
  const status = STATUSES.find((s) => s === row.status);
  if (!status) throw new Error('Unexpected settlement period status');
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    period_start: day(row.period_start),
    period_end: day(row.period_end),
    status,
    closed_at: row.closed_at ? row.closed_at.toISOString() : null,
    closed_by: row.closed_by,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
  };
}

/** FEAT-BAT-01 A1: tenant-owned settlement periods per carrier account. */
@Injectable()
export class SettlementPeriodsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Opens a period (D5). READ COMMITTED: session, user, role and grants are re-read with ordinary
   * reads (no lock on the shared role rows, so creates for different accounts never wait on each
   * other), then only the carrier account row is locked FOR NO KEY UPDATE. Creates for one account
   * run one at a time and the overlap read, taken after the lock is granted, sees every period
   * committed by the previous holder. A foreign, unknown or ungranted account is the same 404 (D6).
   */
  async create(actor: PeriodActor, input: PeriodInput, correlationId: string) {
    const { merchantId, userId } = actor;
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(PERIOD_PERMISSION)) throw forbidden();
        const scope = await grantedAccounts(tx, actor);
        const granted = await tx.carrierAccount.findFirst({
          where: { AND: [{ id: input.carrier_account_id, merchant_id: merchantId }, scope] },
          select: { id: true },
        });
        if (!granted) throw notFound();
        const account = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM carrier_accounts
          WHERE id = ${input.carrier_account_id}::uuid AND merchant_id = ${merchantId}::uuid
          FOR NO KEY UPDATE`;
        if (account.length === 0) throw notFound();
        const overlap = await tx.auditPeriod.findFirst({
          where: {
            merchant_id: merchantId,
            carrier_account_id: input.carrier_account_id,
            period_start: { lte: input.period_end },
            period_end: { gte: input.period_start },
          },
          select: { id: true },
        });
        if (overlap)
          throw new CanonicalApiException(
            409,
            'PERIOD_OVERLAP',
            'Kỳ đối soát bị trùng thời gian',
            false
          );
        const row = await tx.auditPeriod.create({
          data: { ...input, merchant_id: merchantId, status: 'OPEN', created_by: userId },
        });
        // D8: structured fields only; the correlation ID only when it is a UUID.
        const correlation = isUuid(correlationId) ? correlationId : null;
        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: userId,
            actor: userId,
            action: 'settlement_period.opened',
            entity_type: 'settlement_period',
            entity_id: row.id,
            new_value: {
              correlation_id: correlation,
              carrier_account_id: row.carrier_account_id,
              period_start: day(row.period_start),
              period_end: day(row.period_end),
              status: row.status,
            },
            reason: correlation ? `correlation_id:${correlation}` : null,
          },
        });
        return toPeriod(row);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }
    );
  }

  /**
   * Read-only (D5): session, user, role and grants are ordinary reads in the same RepeatableRead
   * snapshot as the rows, so a grant or session ended before the snapshot cannot read them. Only
   * periods of accounts inside the actor's grants are listed, whatever the filter (D6).
   */
  async list(actor: PeriodActor, q: ListInput) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(PERIOD_PERMISSION)) throw forbidden();
        const scope = await grantedAccounts(tx, actor);
        const rows = await tx.auditPeriod.findMany({
          where: {
            merchant_id: actor.merchantId,
            ...(q.carrier_account_id && { carrier_account_id: q.carrier_account_id }),
            carrier_account: { is: scope },
          },
          orderBy: [{ period_start: 'desc' }, { id: 'asc' }],
          skip: (q.page - 1) * q.page_size,
          take: q.page_size,
        });
        return rows.map(toPeriod);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }
}
