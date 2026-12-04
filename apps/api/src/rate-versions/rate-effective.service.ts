import { Inject, Injectable } from '@nestjs/common';
import type { RateEffectiveVersion } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { effectiveQuery } from './rate-effective-input';
import { VIEW_PERMISSION, accountFilter, type RateActor } from './rate-versions.service';

/** FEAT-RATE-04 D1: only an approved version can be effective; drafts and reviews never are. */
export const EFFECTIVE_STATUS = 'APPROVED';

const notFound = (): never => {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy biểu giá');
};
const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với biểu giá');
};
const day = (d: Date) => d.toISOString().slice(0, 10);

type CoveringRow = { id: string; version: number; effective_from: Date; effective_to: Date | null };

/**
 * D4: the exclusion constraint keeps approved ranges of one account and service disjoint, so at
 * most one row covers a date. Two rows mean the guarantee is gone: fail closed rather than pick.
 */
export function coverageOf(rows: CoveringRow[]): RateEffectiveVersion['version'] {
  if (rows.length > 1) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu biểu giá không hợp lệ', false);
  }
  const [row] = rows;
  return row
    ? {
        id: row.id,
        version: row.version,
        effective_from: day(row.effective_from),
        effective_to: row.effective_to ? day(row.effective_to) : null,
      }
    : null;
}

/**
 * The approved versions of one shop, account and service whose range holds `date` (YYYY-MM-DD).
 * Both ends inclusive; an open end (null) covers every later date (FEAT-RATE-02 D2). Shared with
 * FEAT-AUD-01 A2 so the expected fee selects exactly what this endpoint reports.
 */
export function approvedOn(
  merchant_id: string,
  carrier_account_id: string,
  service_code: string,
  date: string
) {
  const on = new Date(`${date}T00:00:00Z`);
  return {
    merchant_id,
    carrier_account_id,
    service_code,
    status: EFFECTIVE_STATUS,
    effective_from: { lte: on },
    OR: [{ effective_to: null }, { effective_to: { gte: on } }],
  };
}

/** FEAT-RATE-04 A1: which approved rate version of an account and service applies on a date. */
@Injectable()
export class RateEffectiveService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D5: plain reads in one RepeatableRead transaction (no locks): session validity and the view
   * grant first, then the query is validated, then the carrier account grant and tenant (404).
   */
  async select(actor: RateActor, rawQuery: unknown): Promise<RateEffectiveVersion> {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(VIEW_PERMISSION)) forbidden();
        const q = effectiveQuery(rawQuery);
        const allowed = (await accountFilter(tx, actor)).carrier_account_id?.in;
        if (allowed && !allowed.includes(q.carrier_account_id)) notFound();
        const account = await tx.carrierAccount.findFirst({
          where: { id: q.carrier_account_id, merchant_id: actor.merchantId },
          select: { id: true },
        });
        if (!account) notFound();
        const rows = await tx.rateContractVersion.findMany({
          where: approvedOn(actor.merchantId, q.carrier_account_id, q.service_code, q.date),
          select: { id: true, version: true, effective_from: true, effective_to: true },
          orderBy: { version: 'desc' },
          take: 2,
        });
        const version = coverageOf(rows);
        return {
          carrier_account_id: q.carrier_account_id,
          service_code: q.service_code,
          date: q.date,
          basis: q.basis,
          coverage: version ? 'COVERED' : 'UNCOVERED',
          version,
        };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }
}
