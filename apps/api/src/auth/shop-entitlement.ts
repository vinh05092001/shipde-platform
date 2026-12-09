import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from './auth.service';

export const capability = 'CARRIER_PERFORMANCE_READ' as const;

export function unavailable() {
  return new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Không thể đọc quyền báo cáo', true);
}

export async function effectiveAccess(tx: Prisma.TransactionClient, merchant_id: string) {
  const policy = await tx.productCapability
    .findUnique({
      where: { id: capability },
      select: {
        default_enabled: true,
        assignments: {
          where: { merchant_id },
          select: { enabled: true, version: true },
        },
      },
    })
    .catch(() => {
      throw unavailable();
    });
  if (policy?.default_enabled !== true) throw unavailable();
  const [row] = policy.assignments;
  if (
    row &&
    (typeof row.enabled !== 'boolean' || !Number.isInteger(row.version) || row.version < 1)
  )
    throw unavailable();
  return {
    capability_id: capability,
    enabled: row?.enabled ?? policy.default_enabled,
    source: row ? ('explicit' as const) : ('default' as const),
    version: row?.version ?? 0,
  };
}
