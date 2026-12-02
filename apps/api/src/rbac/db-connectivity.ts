import { Prisma } from '@prisma/client';

// Prisma codes for an unreachable, timed-out or contended database: a retry can succeed.
const DB_CONNECTIVITY_CODES = new Set([
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2028',
  'P2034',
]);

/**
 * True only for database connectivity failures, which map to a retryable 503.
 * Any other error is a defect and must surface as 500, not as "try again later".
 */
export function isDatabaseConnectivityError(err: unknown): boolean {
  if (
    err instanceof Prisma.PrismaClientInitializationError ||
    err instanceof Prisma.PrismaClientRustPanicError
  ) {
    return true;
  }
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && DB_CONNECTIVITY_CODES.has(err.code)
  );
}
