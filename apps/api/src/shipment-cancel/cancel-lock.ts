import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError } from '../rbac/rbac.service';

const ATTEMPTS = 3;

/**
 * D4: runs one cancel step in a single READ COMMITTED transaction on one pooled connection (never a
 * second one while it is open). Its first shipment statement is the row lock (`lockShipment`), so
 * each later statement sees everything committed before the lock was granted. A deadlock rolls the
 * step back and it runs again, at most three times; the error then reaches the filter as before.
 */
export async function locked<T>(
  db: PrismaService,
  run: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await db.extended.$transaction(run, { isolationLevel: 'ReadCommitted' })) as T;
    } catch (error) {
      const aborted =
        !(error instanceof CanonicalApiException) && isDeadlockOrSerializationError(error);
      if (!aborted || attempt >= ATTEMPTS) throw error;
    }
  }
}
