import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CarrierStatementDuplicateDeductions } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { StatementActor } from './carrier-statements.service';
import {
  DEDUCTION_RULE_VERSION,
  detectDuplicateDeductions,
  type LedgerLine,
} from './duplicate-deductions';
import { FEE_COLUMNS } from './statement-lines';

/** D2: the RBAC matrix "Run/review audit" grant (Owner, Accountant, Finance). */
export const REVIEW_AUDIT_PERMISSION = 'reconciliation:run_review_audit';

type Tx = Prisma.TransactionClient;

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền rà soát đối soát');
}

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê');
}

/**
 * D2: read-only, so the session, user, role and grants are ordinary reads in one RepeatableRead
 * snapshot (no FOR UPDATE), together with the import and its lines.
 */
async function readReviewer(tx: Tx, rbac: RbacService, actor: StatementActor) {
  const permissions = await readActorPermissions(tx, rbac, actor);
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
  if (!user || user.role === 'PLATFORM_ADMIN' || !permissions.has(REVIEW_AUDIT_PERMISSION)) {
    forbidden();
  }
  const { role, custom_role_id, ...scopes } = user;
  return accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
}

/** FEAT-AUD-05 A1: the deduction ledger of one staged statement and its abnormal repetitions. */
@Injectable()
export class DuplicateDeductionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async review(actor: StatementActor, id: string): Promise<CarrierStatementDuplicateDeductions> {
    const merchant_id = actor.merchantId;
    return inScopeSnapshot(this.db, async (tx: Tx) => {
      const scope = await readReviewer(tx, this.rbac, actor);
      if (!isUuid(id)) notFound();
      const statement = await tx.carrierStatementImport.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        select: {
          id: true,
          carrier_account_id: true,
          revision: true,
          status: true,
          line_count: true,
        },
      });
      if (!statement) notFound();
      // D2: an account outside the reviewer's carrier account scope is the same 404 as no import.
      const account = await tx.carrierAccount.findFirst({
        where: { AND: [{ id: statement.carrier_account_id, merchant_id }, scope] },
        select: { id: true },
      });
      if (!account) notFound();
      // D4: ERROR lines (unreliable amounts) are left out and counted as excluded.
      const rows = await tx.carrierStatementImportLine.findMany({
        where: {
          import_id: statement.id,
          merchant_id,
          status: { not: 'ERROR' },
          waybill: { not: null },
        },
        orderBy: { row_number: 'asc' },
        select: {
          id: true,
          row_number: true,
          waybill: true,
          batch_ref: true,
          reported_on: true,
          raw_sha256: true,
          fee_base_vnd: true,
          fee_surcharge_vnd: true,
          fee_cod_vnd: true,
          fee_insurance_vnd: true,
          fee_return_vnd: true,
          fee_vat_vnd: true,
        },
      });
      const lines: LedgerLine[] = rows.map((row) => ({
        id: row.id,
        row_number: row.row_number,
        waybill: row.waybill,
        batch_ref: row.batch_ref,
        reported_on: row.reported_on,
        raw_sha256: row.raw_sha256,
        fees: Object.fromEntries(FEE_COLUMNS.map((c) => [c, row[c]])) as LedgerLine['fees'],
      }));
      return {
        import_id: statement.id,
        carrier_account_id: statement.carrier_account_id,
        revision: statement.revision,
        import_status: statement.status as CarrierStatementDuplicateDeductions['import_status'],
        rule_version: DEDUCTION_RULE_VERSION,
        line_count: statement.line_count,
        scanned_line_count: lines.length,
        excluded_line_count: statement.line_count - lines.length,
        ...detectDuplicateDeductions(lines),
      };
    });
  }
}
