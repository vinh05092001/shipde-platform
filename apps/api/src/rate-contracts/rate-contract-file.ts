import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';

/** D3: user-controlled names never reach the object key; the prefix pins the tenant. */
export function tenantPrefix(merchantId: string): string {
  return `merchants/${merchantId}/rate-contracts/`;
}

export function objectKey(merchantId: string, documentId: string, sha: string): string {
  return `${tenantPrefix(merchantId)}${documentId}/${sha.slice(0, 16)}.pdf`;
}

/** Stored keys and buckets are trusted only inside this tenant's prefix and the current bucket. */
export function ownsObject(merchantId: string, bucket: string, key: string, current: string) {
  return bucket === current && key.startsWith(tenantPrefix(merchantId)) && !key.includes('..');
}

/**
 * D6: reuse the attachment orphan ledger. The PENDING row commits before the S3 write, so a crash
 * between the write and the document commit leaves a recorded key instead of an untracked object.
 */
export function reserveObject(
  prisma: PrismaService,
  merchantId: string,
  key: string,
  bucket: string,
  correlationId: string
) {
  return prisma.attachmentOrphanCleanup.create({
    data: {
      merchant_id: merchantId,
      storage_key: key,
      storage_bucket: bucket,
      reason: 'RATE_CONTRACT_UPLOAD',
      status: 'PENDING',
      correlation_id: correlationId.slice(0, 128),
    },
    select: { id: true },
  });
}

/** Compensating delete for an object whose document never committed. */
export async function discardObject(
  prisma: PrismaService,
  storage: StorageService,
  merchantId: string,
  intentId: string,
  key: string,
  bucket: string
): Promise<void> {
  const owned = ownsObject(merchantId, bucket, key, bucket);
  const status = owned
    ? await storage.deleteObject(key).then(
        () => 'DONE',
        () => 'ORPHANED'
      )
    : 'ORPHANED';
  await prisma.attachmentOrphanCleanup
    .updateMany({
      where: { id: intentId, merchant_id: merchantId, status: 'PENDING' },
      data: { status, error_code: 'RATE_CONTRACT_NOT_COMMITTED' },
    })
    .catch(() => undefined);
}
