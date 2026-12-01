import { ImportStatus, ImportAuditEvent } from '@shipde/contracts';
import type { ActorContext } from '../rbac/rbac.dto';
import type { PrismaService } from '../prisma/prisma.service';
import { auditImport } from './import-audit';
import { IMPORT_RULE_VERSIONS } from './import-mapping';

// A VALIDATING claim older than this is treated as abandoned and may be reclaimed.
export const STALE_IMPORT_CLAIM_MS = 2 * 60 * 1000;
const RECOVERY_BATCH = 50;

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
): Promise<Date | null> {
  const claimedAt = new Date();
  const { count } = await prisma.import.updateMany({
    where: {
      id: importId,
      merchant_id: merchantId,
      OR: [
        { status: ImportStatus.UPLOADED },
        { status: ImportStatus.VALIDATING, updated_at: { lt: staleCutoff() } },
      ],
    },
    data: { status: ImportStatus.VALIDATING, updated_at: claimedAt },
  });
  return count > 0 ? claimedAt : null;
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

/** Fail and audit only the exact validation claim that diagnosed the input error. */
export async function markImportFailed(
  prisma: PrismaService,
  merchantId: string,
  importId: string,
  claimedAt: Date,
  err: ImportProcessingError,
  actor?: ActorContext,
  clientIp?: string,
  correlationId?: string
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.import.updateMany({
      where: {
        id: importId,
        merchant_id: merchantId,
        status: ImportStatus.VALIDATING,
        updated_at: claimedAt,
      },
      data: {
        status: ImportStatus.FAILED,
        header_mapping: IMPORT_RULE_VERSIONS,
        control_totals: { error_code: err.code, error_message: err.message.substring(0, 500) },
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
      { ...IMPORT_RULE_VERSIONS, error_code: err.code }
    );
  });
}
