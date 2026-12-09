import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type BankStatementPromotion as PromotionRow } from '@prisma/client';
import type { BankStatementPromotion } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { UUID } from './bank-statement-input';
import { IMPORT_PERMISSION, type BankActor } from './bank-statements.service';
import { requireCapability } from '../auth/capability-gate';

type Tx = Prisma.TransactionClient;
type Statement = {
  id: string;
  revision: number;
  status: string;
  file_sha256: string;
  duplicate_line_count: number;
};
/** D19: what a STAGED import would promote, and how many of those ids the shop already holds. */
type Plan = { credit: number; debit: number; held: number };

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy sao kê ngân hàng');
};
const conflict = (code: string, message: string): never => {
  throw new CanonicalApiException(409, code, message);
};

/** D21: the promotion as stored, answered the same way to the first request and every replay. */
export function promotionView(revision: number, row: PromotionRow): BankStatementPromotion {
  return {
    import_id: row.import_id,
    revision,
    raw_source_file_id: row.raw_source_file_id,
    transaction_count: row.transaction_count,
    credit_transaction_count: row.credit_transaction_count,
    debit_transaction_count: row.debit_transaction_count,
    duplicate_line_count: row.duplicate_line_count,
    promoted_by: row.promoted_by,
    promoted_at: row.promoted_at.toISOString(),
  };
}

/** FEAT-IMP-05 A3: promote a STAGED bank statement import into bank transactions (D18-D22). */
@Injectable()
export class BankPromotionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async promote(actor: BankActor, importId: string, correlationId: string) {
    try {
      return await this.db.$transaction((tx) => this.run(tx, actor, importId, correlationId), {
        // D18: READ COMMITTED, so a request waiting on the shop lock sees what committed meanwhile.
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 10_000,
        timeout: 120_000,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Sao kê vừa được chuyển, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  async run(tx: Tx, actor: BankActor, importId: string, correlationId: string) {
    const { merchantId, userId } = actor;
    // D18: the A1 shop lock serializes uploads and promotions; then the grant is re-read.
    await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
    await this.rbac.lockAndAuthorizeActor(tx, actor, [IMPORT_PERMISSION]);
    await requireCapability(tx, merchantId, 'COD_BANK_RECONCILIATION', actor);
    // An unknown, malformed or foreign id is the same 404, checked after authorization.
    if (!UUID.test(importId)) notFound();
    const statement: Statement | null = await tx.bankStatementImport.findFirst({
      where: { id: importId.toLowerCase(), merchant_id: merchantId },
      select: {
        id: true,
        revision: true,
        status: true,
        file_sha256: true,
        duplicate_line_count: true,
      },
    });
    if (!statement) return notFound();
    const done = await tx.bankStatementPromotion.findFirst({
      where: { import_id: statement.id, merchant_id: merchantId },
    });
    if (done) return { created: false, data: promotionView(statement.revision, done) };
    if (statement.status !== 'STAGED') {
      conflict('IMPORT_NOT_STAGED', 'Sao kê bị chặn do lỗi dữ liệu, không thể chuyển');
    }
    const plan = await this.plan(tx, merchantId, statement.id);
    // D20: a transaction already promoted is never promoted again or overwritten: all or nothing.
    if (plan.held > 0) {
      conflict('TRANSACTION_ALREADY_PROMOTED', 'Sao kê có giao dịch đã được chuyển trước đó');
    }
    // D21: the FEAT-IMP-01 raw file of the same bytes, found by checksum, never named by the client.
    const raw = await tx.rawSourceFile.findFirst({
      where: {
        merchant_id: merchantId,
        source_type: 'BANK_STATEMENT',
        sha256: statement.file_sha256,
      },
      select: { id: true },
    });
    const promotedAt = new Date();
    const row = await tx.bankStatementPromotion.create({
      data: {
        merchant_id: merchantId,
        import_id: statement.id,
        raw_source_file_id: raw?.id ?? null,
        transaction_count: plan.credit + plan.debit,
        credit_transaction_count: plan.credit,
        debit_transaction_count: plan.debit,
        duplicate_line_count: statement.duplicate_line_count,
        promoted_by: userId,
        promoted_at: promotedAt,
      },
    });
    const inserted = await this.insertTransactions(tx, merchantId, statement.id, promotedAt);
    // Same snapshot under the shop lock: anything else means the plan and the insert disagree.
    if (inserted !== row.transaction_count) throw new Error('Promotion count mismatch');
    // D22: structured audit; no file name, transaction id, reference, name or amount.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'bank_statement_import.promoted',
        entity_type: 'bank_statement_import',
        entity_id: statement.id,
        new_value: {
          revision: statement.revision,
          transaction_count: row.transaction_count,
          credit_transaction_count: row.credit_transaction_count,
          debit_transaction_count: row.debit_transaction_count,
          duplicate_line_count: row.duplicate_line_count,
          source_file_linked: row.raw_source_file_id !== null,
        },
        reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
      },
    });
    return { created: true, data: promotionView(statement.revision, row) };
  }

  /** D19/D20: the import's non-error, non-duplicate lines by direction, and ids the shop holds. */
  private async plan(tx: Tx, merchantId: string, importId: string): Promise<Plan> {
    const [plan] = await tx.$queryRaw<Plan[]>`
      SELECT count(*) FILTER (WHERE l.direction = 'CREDIT')::int AS credit,
             count(*) FILTER (WHERE l.direction = 'DEBIT')::int AS debit,
             count(t.id)::int AS held
      FROM bank_statement_import_lines l
      LEFT JOIN bank_transactions t
        ON t.merchant_id = l.merchant_id AND t.transaction_id = l.transaction_id
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND l.status <> 'ERROR' AND NOT l.is_duplicate`;
    return plan;
  }

  /** D19: one transaction per promotable line, copied from the staged line in the database. */
  private insertTransactions(tx: Tx, merchantId: string, importId: string, promotedAt: Date) {
    return tx.$executeRaw`
      INSERT INTO bank_transactions (id, merchant_id, transaction_id, posted_at, amount_vnd,
        direction, transfer_reference, counterparty_name_masked, canonical_sha256, import_id,
        line_id, row_number, promoted_at)
      SELECT gen_random_uuid(), l.merchant_id, l.transaction_id, l.posted_at, l.amount_vnd,
        l.direction, l.transfer_reference, l.counterparty_name_masked, l.canonical_sha256,
        l.import_id, l.id, l.row_number, ${promotedAt}::timestamptz
      FROM bank_statement_import_lines l
      WHERE l.import_id = ${importId}::uuid AND l.merchant_id = ${merchantId}::uuid
        AND l.status <> 'ERROR' AND NOT l.is_duplicate`;
  }
}
