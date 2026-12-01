import { ImportStatus, ImportAuditEvent } from '@shipde/contracts';
import type { ActorContext } from '../rbac/rbac.dto';
import type { PrismaService } from '../prisma/prisma.service';
import { auditImport } from './import-audit';

// A VALIDATING claim older than this is treated as abandoned and may be reclaimed.
export const STALE_IMPORT_CLAIM_MS = 2 * 60 * 1000;
const RECOVERY_BATCH = 50;
const PUBLIC_PROCESSING_ERROR = 'Lỗi xử lý nội bộ khi kiểm tra tệp tin';

/** A known, client-safe processing failure. Any other error is reported generically. */
export class ImportProcessingError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

const staleCutoff = () => new Date(Date.now() - STALE_IMPORT_CLAIM_MS);

/**
 * Persists UPLOADED -> VALIDATING with one conditional update. Only one worker wins a claim;
 * an expired VALIDATING claim (crashed worker) can be reclaimed.
 */
export async function claimImport(
  prisma: PrismaService,
  merchantId: string,
  importId: string
): Promise<boolean> {
  const { count } = await prisma.import.updateMany({
    where: {
      id: importId,
      merchant_id: merchantId,
      OR: [
        { status: ImportStatus.UPLOADED },
        { status: ImportStatus.VALIDATING, updated_at: { lt: staleCutoff() } },
      ],
    },
    data: { status: ImportStatus.VALIDATING },
  });
  return count > 0;
}

/** Imports left UPLOADED or VALIDATING past the claim window, across tenants (system sweep). */
export function findStaleImports(prisma: PrismaService) {
  return prisma.import.findMany({
    where: {
      status: { in: [ImportStatus.UPLOADED, ImportStatus.VALIDATING] },
      updated_at: { lt: staleCutoff() },
    },
    orderBy: { updated_at: 'asc' },
    take: RECOVERY_BATCH,
    select: { id: true, merchant_id: true },
  });
}

/**
 * Persists FAILED (plus audit) in its own transaction, after the processing transaction rolled
 * back. One conditional update on tenant and an in-progress status: a result another worker
 * committed meanwhile is never overwritten, and the audit is written only when a row changed.
 */
export async function markImportFailed(
  prisma: PrismaService,
  merchantId: string,
  importId: string,
  err: unknown,
  actor?: ActorContext,
  clientIp?: string,
  correlationId?: string
): Promise<void> {
  const known = err instanceof ImportProcessingError;
  const code = known ? err.code : 'PROCESSING_ERROR';
  const message = (known && err.message) || PUBLIC_PROCESSING_ERROR;
  if (!known) {
    console.error(`[ImportsService] Import ${importId} processing failed:`, err);
  }
  try {
    await prisma.$transaction(async (tx: any) => {
      const { count } = await tx.import.updateMany({
        where: {
          id: importId,
          merchant_id: merchantId,
          status: { in: [ImportStatus.UPLOADED, ImportStatus.VALIDATING] },
        },
        data: {
          status: ImportStatus.FAILED,
          control_totals: { error_code: code, error_message: message.substring(0, 500) },
        },
      });
      if (count === 0) return;
      await auditImport(
        tx,
        merchantId,
        actor,
        correlationId,
        clientIp,
        ImportAuditEvent.IMPORT_PROCESSING_FAILED,
        'import',
        importId,
        { error_code: code }
      );
    });
  } catch (persistErr) {
    console.error(
      `[ImportsService] Failed to persist durable processing failure for import ${importId}:`,
      persistErr
    );
  }
}
