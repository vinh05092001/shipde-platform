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
  type LineShapeRow,
  type LineTally,
  type StoredLineRow,
} from './statement-validation';

type Tx = Prisma.TransactionClient;

/**
 * Per stored line: whether it carries a BLOCKING issue, a WARNING issue, any issue, and the columns
 * its REQUIRED or INVALID_AMOUNT issues name (an `issues` value that is not an array reads as none;
 * the tally fails closed on it).
 */
const ISSUE_FLAGS = Prisma.sql`CROSS JOIN LATERAL (
        SELECT COALESCE(bool_or(i->>'severity' = 'BLOCKING'), false) AS blocking,
          COALESCE(bool_or(i->>'severity' = 'WARNING'), false) AS warning,
          COUNT(*) > 0 AS issued,
          COALESCE(array_agg(i->>'field') FILTER (WHERE i->>'code' IN ('REQUIRED', 'INVALID_AMOUNT')),
            '{}') AS amount_issue_fields
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(l.issues) = 'array' THEN l.issues ELSE '[]'::jsonb END
        ) AS i
      ) b`;

export const notFound = () =>
  new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy lần nhập bảng kê');

/**
 * The FEAT-IMP-04 account scope: a platform admin or missing member sees nothing (the canonical
 * 404). Shared by the A1 report and the A2 issue lines.
 */
export async function validationScope(tx: Tx, actor: StatementActor) {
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
        const scope = await validationScope(tx, actor);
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
        const shapes = await this.lineShapes(tx, header.id, actor.merchantId);
        const lines = await this.lines(tx, header.id, actor.merchantId);
        return buildValidationReport(header, tally, groups, lineBatches, shapes, lines);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /**
   * D3: line counts by status, by issue severity and the lowest and highest row number, in one
   * pass. D6: a line whose status is not VALID, WARNING or ERROR is counted in `unknown_status` (it
   * never falls out of the status counts), a stored `issues` value that is not a JSON array is
   * counted, not read, and a VALID or WARNING line without a batch reference (FEAT-IMP-04 makes a
   * missing reference a blocking ERROR) is counted in `missing_batch_ref`, since the per-batch read
   * leaves NULL references out; any of them makes the report fail closed. Round 7: a stored `[]`
   * is malformed too (the writer stores an issue-free line as NULL, carrier-statements.service.ts
   * `lineRow`), and the line amounts are held to the writer's rules (statement-lines.ts:29,
   * :100-106, :114-116): each 0 to 9 999 999 999, the fee total the sum of the six fees (NULL when
   * one is NULL), and an amount NULL exactly when its column carries REQUIRED or INVALID_AMOUNT.
   */
  private tally(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<LineTally[]>`
      SELECT COUNT(*)::int AS stored,
        COUNT(*) FILTER (WHERE l.status = 'VALID')::int AS valid,
        COUNT(*) FILTER (WHERE l.status = 'WARNING')::int AS warning,
        COUNT(*) FILTER (WHERE l.status = 'ERROR')::int AS error,
        COUNT(*) FILTER (WHERE l.status IS NULL OR l.status NOT IN ('VALID', 'WARNING', 'ERROR'))::int
          AS unknown_status,
        COUNT(*) FILTER (WHERE b.blocking)::int AS blocking_lines,
        COUNT(*) FILTER (WHERE b.warning)::int AS warning_lines,
        COALESCE(MIN(l.row_number), 1)::int AS min_row,
        COALESCE(MAX(l.row_number), 0)::int AS max_row,
        COUNT(*) FILTER (WHERE l.issues IS NOT NULL AND (jsonb_typeof(l.issues) <> 'array'
          OR l.issues = '[]'::jsonb))::int AS malformed_issues,
        COUNT(*) FILTER (WHERE l.status IN ('VALID', 'WARNING') AND (l.batch_ref IS NULL OR l.batch_ref = ''))::int
          AS missing_batch_ref,
        COUNT(*) FILTER (WHERE LEAST(l.cod_vnd, l.fee_base_vnd, l.fee_surcharge_vnd, l.fee_cod_vnd,
            l.fee_insurance_vnd, l.fee_return_vnd, l.fee_vat_vnd) < 0
          OR GREATEST(l.cod_vnd, l.fee_base_vnd, l.fee_surcharge_vnd, l.fee_cod_vnd,
            l.fee_insurance_vnd, l.fee_return_vnd, l.fee_vat_vnd) > 9999999999)::int
          AS amount_out_of_domain,
        COUNT(*) FILTER (WHERE l.fee_total_vnd IS DISTINCT FROM (l.fee_base_vnd + l.fee_surcharge_vnd
          + l.fee_cod_vnd + l.fee_insurance_vnd + l.fee_return_vnd + l.fee_vat_vnd))::int
          AS fee_total_not_derived,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM (VALUES ('cod_vnd', l.cod_vnd), ('fee_base_vnd', l.fee_base_vnd),
            ('fee_surcharge_vnd', l.fee_surcharge_vnd), ('fee_cod_vnd', l.fee_cod_vnd),
            ('fee_insurance_vnd', l.fee_insurance_vnd), ('fee_return_vnd', l.fee_return_vnd),
            ('fee_vat_vnd', l.fee_vat_vnd)) AS a(field, amount)
          WHERE (a.amount IS NULL) <> (a.field = ANY(b.amount_issue_fields))))::int
          AS amount_null_unflagged
      FROM carrier_statement_import_lines l
      ${ISSUE_FLAGS}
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
   * D6 round 7: with its blocking lines and COD and fee sums (NULL as 0, statement-lines.ts:194-195)
   * the batch control result is re-derived. The sums are exact (at most 49 999 x 6 x 9 999 999 999,
   * below 2^53); a larger one is not a safe integer and fails closed.
   */
  private lineBatches(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<BatchLineRow[]>`
      SELECT l.batch_ref, COUNT(*)::int AS line_count,
        COUNT(*) FILTER (WHERE b.blocking)::int AS blocking_lines,
        COALESCE(SUM(l.cod_vnd), 0)::float8 AS cod_total_vnd,
        COALESCE(SUM(l.fee_total_vnd), 0)::float8 AS fee_total_vnd
      FROM carrier_statement_import_lines l
      ${ISSUE_FLAGS}
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND l.batch_ref IS NOT NULL
      GROUP BY l.batch_ref`;
  }

  /**
   * D6 round 8: every stored line with every column the writer derives (not the raw payload), so
   * the import is replayed through the writer and every value-issue coupling is checked both ways.
   * Amounts are read as decimal text (exact), the date as YYYY-MM-DD; a date the writer cannot
   * store (infinite, before year 1) reads as `!`, which the writer refuses, so it fails closed.
   */
  private lines(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<StoredLineRow[]>`
      SELECT l.row_number, l.status, l.waybill, l.source_order_id, l.batch_ref,
        CASE WHEN l.reported_on IS NULL THEN NULL
          WHEN isfinite(l.reported_on) AND l.reported_on >= DATE '0001-01-01'
            THEN to_char(l.reported_on, 'YYYY-MM-DD')
          ELSE '!' END AS reported_on,
        l.cod_vnd::text AS cod_vnd, l.fee_base_vnd::text AS fee_base_vnd,
        l.fee_surcharge_vnd::text AS fee_surcharge_vnd, l.fee_cod_vnd::text AS fee_cod_vnd,
        l.fee_insurance_vnd::text AS fee_insurance_vnd, l.fee_return_vnd::text AS fee_return_vnd,
        l.fee_vat_vnd::text AS fee_vat_vnd, l.fee_total_vnd::text AS fee_total_vnd,
        l.charged_weight_g, l.issues
      FROM carrier_statement_import_lines l
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
      ORDER BY l.row_number`;
  }

  /** D6 round 7: the stored lines by (status, blocking, any issue), so each status is re-derived. */
  private lineShapes(tx: Tx, importId: string, merchantId: string) {
    return tx.$queryRaw<LineShapeRow[]>`
      SELECT l.status, b.blocking, b.issued, COUNT(*)::int AS line_count
      FROM carrier_statement_import_lines l
      ${ISSUE_FLAGS}
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
      GROUP BY 1, 2, 3`;
  }
}
