import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankStatementImport as ImportRow } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import type { BankStatementImport } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
import { checkFile } from '../imports/import-file';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import { invalid, UUID, type BankStatementInput } from './bank-statement-input';
import {
  BANK_RULE_VERSIONS,
  BankFileError,
  readBankStatement,
  settleBankStatement,
  type BankLine,
  type LineIssue,
} from './bank-statement-lines';
import { requireCapability } from '../auth/capability-gate';

/** D2: the RBAC matrix "Import settlement/bank" grant (Owner, Accountant, Finance). */
export const IMPORT_PERMISSION = 'reconciliation:import_settlement_bank';
/** The response lists the issues of the first lines that have any; every issue stays stored. */
export const ISSUE_LINES = 100;
/** Transaction ids per earlier-import lookup (bind parameter budget). */
const LOOKUP_CHUNK = 1000;

export type BankActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;

function lineRow(merchantId: string, importId: string, l: BankLine) {
  return {
    import_id: importId,
    merchant_id: merchantId,
    row_number: l.row_number,
    status: l.status,
    raw_payload: l.raw_payload,
    raw_sha256: l.raw_sha256,
    transaction_id: l.transaction_id,
    // The column holds milliseconds; the exact value stays in raw_payload and the canonical hash.
    posted_at: l.posted_at ? new Date(`${l.posted_at.slice(0, 23)}Z`) : null,
    amount_vnd: l.amount_vnd === null ? null : BigInt(l.amount_vnd),
    direction: l.direction,
    transfer_reference: l.transfer_reference,
    counterparty_name_masked: l.counterparty_name_masked,
    canonical_sha256: l.canonical_sha256,
    is_duplicate: l.duplicate,
    issues: l.issues.length ? (l.issues as unknown as Prisma.InputJsonArray) : Prisma.DbNull,
  };
}

function toImport(
  row: ImportRow,
  issueLines: Array<{ row_number: number; issues: Prisma.JsonValue }>
): BankStatementImport {
  const issues = issueLines.flatMap((l) =>
    ((l.issues ?? []) as unknown as LineIssue[]).map((i) => ({
      row_number: l.row_number,
      field: i.field,
      code: i.code,
      severity: i.severity,
    }))
  );
  // Every stored column except the tenant and the private storage path (closed response schema).
  const { merchant_id: _tenant, storage_path: _path, ...stored } = row;
  return {
    ...stored,
    status: row.status as BankStatementImport['status'],
    issues,
    issues_truncated: row.error_line_count + row.warning_line_count > issueLines.length,
    created_at: row.created_at.toISOString(),
  };
}

/** Strict UTF-8 without U+0000 (PostgreSQL JSONB cannot hold it): refused, never rewritten. */
function decodeText(file: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    throw new BankFileError('INVALID_ENCODING');
  }
  if (text.includes('\u0000')) throw new BankFileError('INVALID_ENCODING');
  return text;
}

/** The import as the upload answers it; FEAT-IMP-05 A2 answers one import the same way. */
export async function importView(tx: Tx, row: ImportRow): Promise<BankStatementImport> {
  const issueLines = await tx.bankStatementImportLine.findMany({
    where: { import_id: row.id, merchant_id: row.merchant_id, status: { not: 'VALID' } },
    orderBy: { row_number: 'asc' },
    take: ISSUE_LINES,
    select: { row_number: true, issues: true },
  });
  return toImport(row, issueLines);
}

/** FEAT-IMP-05 A1: validate a bank statement file and stage its transactions with lineage. */
@Injectable()
export class BankStatementsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  async importStatement(actor: BankActor, input: BankStatementInput, correlationId: string) {
    const file = input.bytes;
    const { hash } = checkFile(this.config, file, input.file_name, 'text/csv');
    let lines: BankLine[];
    try {
      lines = readBankStatement(decodeText(file));
    } catch (err) {
      if (!(err instanceof BankFileError)) throw err;
      const message = 'Tệp không theo mẫu sao kê v1';
      invalid([{ field: 'content_base64', code: err.code, message }]);
    }
    const { merchantId, userId } = actor;
    let storagePath: string | null = null;
    try {
      return await this.db.$transaction(
        async (tx) => {
          // D9: the shop lock serializes revisions and dedupe; READ COMMITTED gives each later
          // upload a snapshot that includes imports committed while it waited.
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          await this.rbac.lockAndAuthorizeActor(tx, actor, [IMPORT_PERMISSION]);
          await requireCapability(tx, merchantId, 'COD_BANK_RECONCILIATION', actor);
          const where = { merchant_id: merchantId };
          const same = await tx.bankStatementImport.findFirst({
            where: { ...where, file_sha256: hash },
          });
          if (same) return { created: false, data: await importView(tx, same) };
          const last = await tx.bankStatementImport.findFirst({
            where,
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });
          const summary = settleBankStatement(lines, await this.earlier(tx, merchantId, lines));
          const key = `bank-statements/${merchantId}/${randomUUID()}.csv`;
          storagePath = this.storage.objectPath(key);
          await this.storage.putObject(key, file, 'text/csv').catch(() => {
            throw new CanonicalApiException(
              503,
              'STORAGE_UNAVAILABLE',
              'Chưa lưu được tệp sao kê, vui lòng thử lại',
              true
            );
          });
          const facts = {
            revision: (last?.revision ?? 0) + 1,
            file_size_bytes: file.length,
            file_sha256: hash,
            ...BANK_RULE_VERSIONS,
            ...summary,
          };
          const row = await tx.bankStatementImport.create({
            data: {
              ...where,
              ...facts,
              file_name: input.file_name,
              storage_path: storagePath,
              created_by: userId,
            },
          });
          await tx.bankStatementImportLine.createMany({
            data: lines.map((l) => lineRow(merchantId, row.id, l)),
          });
          // D10: structured, masked audit; no file name, transaction, name or reference.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: `bank_statement_import.${row.status.toLowerCase()}`,
              entity_type: 'bank_statement_import',
              entity_id: row.id,
              new_value: facts,
              reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
            },
          });
          return { created: true, data: await importView(tx, row) };
        },
        // D9: READ COMMITTED explicitly, so a second upload waiting on the shop lock sees the first one.
        { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 120_000 }
      );
    } catch (err) {
      if (storagePath) await this.discardUncommitted(merchantId, storagePath);
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(409, 'CONFLICT', 'Sao kê vừa được nhập, hãy thử lại', true);
      }
      throw err;
    }
  }

  /** D7: canonical hashes of the shop's transactions already staged, by transaction id. */
  private async earlier(tx: Tx, merchantId: string, lines: BankLine[]) {
    const ids = [...new Set(lines.flatMap((l) => (l.canonical_sha256 ? [l.transaction_id!] : [])))];
    const known = new Map<string, Set<string>>();
    for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
      const rows = await tx.bankStatementImportLine.findMany({
        where: {
          merchant_id: merchantId,
          transaction_id: { in: ids.slice(i, i + LOOKUP_CHUNK) },
          status: { not: 'ERROR' },
          import: { merchant_id: merchantId, status: 'STAGED' },
        },
        distinct: ['transaction_id', 'canonical_sha256'],
        select: { transaction_id: true, canonical_sha256: true },
      });
      for (const r of rows) {
        const set = known.get(r.transaction_id!) ?? new Set<string>();
        known.set(r.transaction_id!, set.add(r.canonical_sha256!));
      }
    }
    return known;
  }

  /** The commit outcome can be uncertain: delete only an object no committed import references. */
  private async discardUncommitted(merchantId: string, storagePath: string) {
    try {
      const kept = await this.db.bankStatementImport.findFirst({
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
