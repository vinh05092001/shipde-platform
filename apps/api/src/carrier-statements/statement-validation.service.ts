import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { IMPORT_PERMISSION, type StatementActor } from './carrier-statements.service';
import { UUID } from './statement-input';
import {
  type BatchLineRow,
  buildValidationReport,
  type IssueGroupRow,
  type LineTally,
} from './statement-validation';

type Tx = Prisma.TransactionClient;

const notFound = () =>
  new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy lần nhập bảng kê');

/** FEAT-IMP-02 A1: read the staging validation report of one carrier statement import. */
@Injectable()
export class StatementValidationService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D2: one REPEATABLE READ snapshot with ordinary reads (no locks on a read): session validity,
   * grant and carrier account scope are re-read, then the header, the line tally and the issue
   * groups all come from the same snapshot, so the counts agree with each other.
   */
  async report(actor: StatementActor, importId: string) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(IMPORT_PERMISSION)) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền xem lần nhập này');
        }
        // Malformed, unknown, foreign and out-of-scope ids are the same 404.
        if (!UUID.test(importId)) throw notFound();
        const scope = await this.scope(tx, actor);
        const header = await tx.carrierStatementImport.findFirst({
          where: { id: importId, merchant_id: actor.merchantId, carrier_account: scope },
          select: {
            id: true,
            carrier_account_id: true,
            revision: true,
            status: true,
            line_count: true,
            error_line_count: true,
            warning_line_count: true,
            batches: true,
          },
        });
        if (!header) throw notFound();
        const [tally] = await this.tally(tx, header.id, actor.merchantId);
        const groups = await this.issueGroups(tx, header.id, actor.merchantId);
        const lineBatches = await this.lineBatches(tx, header.id, actor.merchantId);
        return buildValidationReport(header, tally, groups, lineBatches);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /** The FEAT-IMP-04 account scope: a platform admin or missing member sees nothing. */
  private async scope(tx: Tx, actor: StatementActor) {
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
    if (!user || user.role === 'PLATFORM_ADMIN') throw notFound();
    const { role, custom_role_id, ...scopes } = user;
    return accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
  }

  /**
   * D3: line counts by status, by issue severity and the lowest and highest row number, in one
   * pass. D6: a line whose status is not VALID, WARNING or ERROR is counted in `unknown_status` (it
   * never falls out of the status counts), a stored `issues` value that is not a JSON array is
   * counted, not read, and a VALID or WARNING line without a batch reference (FEAT-IMP-04 makes a
   * missing reference a blocking ERROR) is counted in `missing_batch_ref`, since the per-batch read
   * leaves NULL references out; any of them makes the report fail closed.
   */
  private tally(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<LineTally[]>`
      SELECT COUNT(*)::int AS stored,
        COUNT(*) FILTER (WHERE l.status = 'VALID')::int AS valid,
        COUNT(*) FILTER (WHERE l.status = 'WARNING')::int AS warning,
        COUNT(*) FILTER (WHERE l.status = 'ERROR')::int AS error,
        COUNT(*) FILTER (WHERE l.status IS NULL OR l.status NOT IN ('VALID', 'WARNING', 'ERROR'))::int
          AS unknown_status,
        COUNT(*) FILTER (WHERE l.status = 'ERROR' AND b.blocking)::int AS error_with_blocking,
        COUNT(*) FILTER (WHERE l.status = 'WARNING' AND b.warning AND NOT b.blocking)::int
          AS warning_with_warning_only,
        COUNT(*) FILTER (WHERE b.blocking)::int AS blocking_lines,
        COUNT(*) FILTER (WHERE b.warning)::int AS warning_lines,
        COALESCE(MIN(l.row_number), 1)::int AS min_row,
        COALESCE(MAX(l.row_number), 0)::int AS max_row,
        COUNT(*) FILTER (WHERE l.issues IS NOT NULL AND jsonb_typeof(l.issues) <> 'array')::int
          AS malformed_issues,
        COUNT(*) FILTER (WHERE l.status IN ('VALID', 'WARNING') AND (l.batch_ref IS NULL OR l.batch_ref = ''))::int
          AS missing_batch_ref
      FROM carrier_statement_import_lines l
      CROSS JOIN LATERAL (
        SELECT COALESCE(bool_or(i->>'severity' = 'BLOCKING'), false) AS blocking,
          COALESCE(bool_or(i->>'severity' = 'WARNING'), false) AS warning
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(l.issues) = 'array' THEN l.issues ELSE '[]'::jsonb END
        ) AS i
      ) b
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid`;
  }

  /**
   * D4: every stored issue grouped by severity, field and code, with its first FIRST_ROWS rows.
   * D6: a field that is not a JSON string reads as NULL (`->>` would turn 123 or true into text),
   * so the report fails closed on it.
   */
  private issueGroups(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<IssueGroupRow[]>`
      SELECT
        CASE WHEN jsonb_typeof(i->'severity') = 'string' THEN i->>'severity' END AS severity,
        CASE WHEN jsonb_typeof(i->'field') = 'string' THEN i->>'field' END AS field,
        CASE WHEN jsonb_typeof(i->'code') = 'string' THEN i->>'code' END AS code,
        COUNT(*)::int AS issue_count,
        COUNT(DISTINCT l.row_number)::int AS line_count,
        (array_agg(DISTINCT l.row_number ORDER BY l.row_number))[1:5] AS first_rows
      FROM carrier_statement_import_lines l
      CROSS JOIN LATERAL jsonb_array_elements(l.issues) AS i
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND jsonb_typeof(l.issues) = 'array'
      GROUP BY 1, 2, 3`;
  }

  /**
   * D3: the stored line count of every batch reference, checked against the batch records. Only
   * ERROR lines may lack a reference (the tally fails closed on any other), so NULL is left out.
   */
  private lineBatches(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<BatchLineRow[]>`
      SELECT l.batch_ref, COUNT(*)::int AS line_count
      FROM carrier_statement_import_lines l
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND l.batch_ref IS NOT NULL
      GROUP BY l.batch_ref`;
  }
}
