import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type CarrierStatementImport as ImportRow } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import type { CarrierStatementImport } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { APP_CONFIG } from '../config.token';
import { checkFile } from '../imports/import-file';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import { invalid, UUID, type StatementImportInput } from './statement-input';
import {
  FEE_COLUMNS,
  STATEMENT_RULE_VERSIONS,
  StatementFileError,
  validateStatement,
  type StatementLine,
} from './statement-lines';
import { withImportJson, withLineJson } from './statement-read-json';
import { corrupt, importSummary, storedIssues } from './statement-read-views';

/** D2: the RBAC matrix "Import settlement/bank" grant (Owner, Accountant, Finance). */
export const IMPORT_PERMISSION = 'reconciliation:import_settlement_bank';
/** The response lists the issues of the first lines that have any; every issue stays stored. */
export const ISSUE_LINES = 100;

export type StatementActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;

const big = (n: number | null) => (n === null ? null : BigInt(n));

export function lineRow(merchantId: string, importId: string, l: StatementLine) {
  const fees = Object.fromEntries(FEE_COLUMNS.map((f) => [f, big(l.fees[f])]));
  return {
    import_id: importId,
    merchant_id: merchantId,
    row_number: l.row_number,
    status: l.status,
    raw_payload: l.raw_payload,
    raw_sha256: l.raw_sha256,
    waybill: l.waybill,
    source_order_id: l.source_order_id,
    batch_ref: l.batch_ref,
    reported_on: l.reported_on ? new Date(`${l.reported_on}T00:00:00.000Z`) : null,
    cod_vnd: big(l.cod_vnd),
    ...fees,
    fee_total_vnd: big(l.fee_total_vnd),
    charged_weight_g: l.charged_weight_g,
    issues: l.issues.length ? (l.issues as unknown as Prisma.InputJsonArray) : Prisma.DbNull,
  };
}

/** A line that has issues, as the import response reads it (status decides what is valid). */
export type IssueLine = { row_number: number; status: string; issues: Prisma.JsonValue };
export const ISSUE_LINE_SELECT = { row_number: true, status: true, issues: true } as const;

/** The import as the upload answered it; every stored value goes through the strict decoders. */
export function toImport(row: ImportRow, issueLines: IssueLine[]): CarrierStatementImport {
  const summary = importSummary(row);
  const issues = issueLines.flatMap((l) => {
    if (l.status === 'VALID') corrupt();
    const rowNumber = l.row_number;
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 1) corrupt();
    return storedIssues(l.status, l.issues).map((i) => ({ row_number: rowNumber, ...i }));
  });
  return {
    ...summary,
    issues,
    issues_truncated: summary.error_line_count + summary.warning_line_count > issueLines.length,
  };
}

/** FEAT-IMP-04 A1: validate a carrier statement file and stage it with line lineage. */
@Injectable()
export class CarrierStatementsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  async importStatement(actor: StatementActor, input: StatementImportInput, correlationId: string) {
    const file = Buffer.from(input.content, 'utf8');
    const { hash } = checkFile(this.config, file, input.file_name, 'text/csv');
    let checked: ReturnType<typeof validateStatement>;
    try {
      checked = validateStatement(input.content);
    } catch (err) {
      if (!(err instanceof StatementFileError)) throw err;
      invalid([{ field: 'content', code: err.code, message: 'Tệp không theo mẫu bảng kê v1' }]);
    }
    const { merchantId, userId } = actor;
    let storagePath: string | null = null;
    try {
      return await this.db.$transaction(
        async (tx) => {
          // D10: the shop lock serializes revisions and duplicate detection; READ COMMITTED gives
          // each later statement a snapshot that includes imports committed while we waited.
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          await this.rbac.lockAndAuthorizeActor(tx, actor, [IMPORT_PERMISSION]);
          await this.findAccount(tx, actor, input.carrier_account_id);
          const where = { merchant_id: merchantId, carrier_account_id: input.carrier_account_id };
          const same = await tx.carrierStatementImport.findFirst({
            where: { ...where, file_sha256: hash },
          });
          if (same) return { created: false, data: await this.view(tx, merchantId, same) };
          const last = await tx.carrierStatementImport.findFirst({
            where,
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });
          const revision = (last?.revision ?? 0) + 1;
          const key = `carrier-statements/${merchantId}/${input.carrier_account_id}/${randomUUID()}.csv`;
          storagePath = this.storage.objectPath(key);
          await this.storage.putObject(key, file, 'text/csv').catch(() => {
            throw new CanonicalApiException(
              503,
              'STORAGE_UNAVAILABLE',
              'Chưa lưu được tệp bảng kê, vui lòng thử lại',
              true
            );
          });
          const count = (s: string) => checked.lines.filter((l) => l.status === s).length;
          const row = await tx.carrierStatementImport.create({
            data: {
              ...where,
              revision,
              status: checked.status,
              file_name: input.file_name,
              file_size_bytes: file.length,
              file_sha256: hash,
              storage_path: storagePath,
              ...STATEMENT_RULE_VERSIONS,
              line_count: checked.lines.length,
              error_line_count: count('ERROR'),
              warning_line_count: count('WARNING'),
              batches: checked.batches as unknown as Prisma.InputJsonArray,
              created_by: userId,
            },
          });
          await tx.carrierStatementImportLine.createMany({
            data: checked.lines.map((l) => lineRow(merchantId, row.id, l)),
          });
          // D11: structured, masked audit; no file name, batch reference or line content.
          const {
            id,
            merchant_id,
            file_name,
            storage_path,
            batches,
            created_by,
            created_at,
            ...summary
          } = row;
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: `carrier_statement_import.${row.status.toLowerCase()}`,
              entity_type: 'carrier_statement_import',
              entity_id: row.id,
              new_value: { ...summary, batch_count: checked.batches.length },
              reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
            },
          });
          return { created: true, data: await this.view(tx, merchantId, row) };
        },
        { maxWait: 10_000, timeout: 120_000 }
      );
    } catch (err) {
      if (storagePath) await this.discardUncommitted(merchantId, storagePath);
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Bảng kê vừa được nhập, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  /** Foreign, missing and out-of-scope accounts are the same field error (D2). */
  private async findAccount(tx: Tx, actor: StatementActor, id: string) {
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
    const notFound = () =>
      invalid([{ field: 'carrier_account_id', code: 'NOT_FOUND', message: 'Không tìm thấy' }]);
    if (!user || user.role === 'PLATFORM_ADMIN') notFound();
    const { role, custom_role_id, ...scopes } = user!;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
    const account = await tx.carrierAccount.findFirst({
      where: { AND: [{ id, merchant_id: actor.merchantId, environment: { not: null } }, scope] },
      select: { id: true },
    });
    if (!account) notFound();
  }

  private async view(tx: Tx, merchantId: string, row: ImportRow) {
    const issueLines = await tx.carrierStatementImportLine.findMany({
      where: { import_id: row.id, merchant_id: merchantId, status: { not: 'VALID' } },
      orderBy: { row_number: 'asc' },
      take: ISSUE_LINES,
      select: ISSUE_LINE_SELECT,
    });
    const [stored] = await withImportJson(tx, merchantId, [row]);
    return toImport(stored, await withLineJson(tx, merchantId, row.id, issueLines));
  }

  /** The commit outcome can be uncertain: delete only an object no committed import references. */
  private async discardUncommitted(merchantId: string, storagePath: string) {
    try {
      const kept = await this.db.carrierStatementImport.findFirst({
        where: { merchant_id: merchantId, storage_path: storagePath },
        select: { id: true },
      });
      if (kept) return;
    } catch {
      return;
    }
    await this.storage.discardObject(storagePath);
  }
}
