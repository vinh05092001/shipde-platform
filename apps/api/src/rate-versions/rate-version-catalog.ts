import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { readLiveCatalogRevision } from '../carrier-catalog/live-revision';

/** The version fields the catalog check needs, read under the version row lock. */
export type CatalogTarget = { carrier_account_id: string; service_code: string };

const notInCatalog = (): never => {
  throw new CanonicalApiException(
    409,
    'SERVICE_NOT_IN_CATALOG',
    'Mã dịch vụ của biểu giá không có trong danh mục dịch vụ của hãng vận chuyển'
  );
};

/**
 * FEAT-RATE-03 D9: an approved version must name an active service of its carrier account's
 * carrier in the live catalog revision. The code match is exact (both sides are upper-case
 * tokens) and there is no alias table, so a generic code or another carrier's code is missing.
 */
export async function assertServiceInCatalog(
  tx: Prisma.TransactionClient,
  merchantId: string,
  target: CatalogTarget
): Promise<void> {
  const account = await tx.carrierAccount.findFirst({
    where: { id: target.carrier_account_id, merchant_id: merchantId },
    select: { carrier_code: true },
  });
  if (!account) return notInCatalog();
  const service = await tx.carrierService.findFirst({
    where: {
      catalogRevision: await readLiveCatalogRevision(tx),
      carrierCode: account.carrier_code,
      code: target.service_code,
      isActive: true,
    },
    select: { id: true },
  });
  if (!service) notInCatalog();
}
