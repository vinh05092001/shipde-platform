import type { Prisma } from '@prisma/client';

export const LIVE_CATALOG_POINTER_ID = 1;

/** Pin one revision per operation. Published row sets stay readable after the pointer advances. */
export async function readLiveCatalogRevision(
  db: Pick<Prisma.TransactionClient, 'carrierCatalogLive'>
) {
  const live = await db.carrierCatalogLive.findUniqueOrThrow({
    where: { id: LIVE_CATALOG_POINTER_ID },
    select: { catalogRevision: true },
  });
  return live.catalogRevision;
}
