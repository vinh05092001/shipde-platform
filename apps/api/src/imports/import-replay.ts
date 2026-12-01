import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';

// Called inside the merchant lock, before revision allocation or storage I/O.
export async function findReplay(
  tx: Prisma.TransactionClient,
  merchantId: string,
  template: string,
  hash: string,
  key?: string
) {
  const existing = await tx.import.findFirst({
    where: { merchant_id: merchantId, template_type: template, file_hash: hash },
  });
  if (!key || existing?.idempotency_key === key) return existing;
  const primary = await tx.import.findFirst({
    where: { merchant_id: merchantId, idempotency_key: key },
    select: { id: true },
  });
  const [alias] = await tx.$queryRaw<
    { import_id: string }[]
  >`SELECT import_id FROM import_replay_keys
 WHERE merchant_id = ${merchantId}::uuid AND idempotency_key = ${key}`;
  const boundId = primary?.id ?? alias?.import_id;
  if (boundId && boundId !== existing?.id) {
    throw new CanonicalApiException(
      409,
      'IDEMPOTENCY_CONFLICT',
      `Khóa bất biến (Idempotency-Key: ${key}) đã được sử dụng cho một tệp khác`,
      false
    );
  }
  if (existing && !boundId) {
    if (!existing.idempotency_key) {
      // A key binding must not renew or invalidate an active validation claim.
      const activeClaim =
        existing.status === 'VALIDATING' ? { updated_at: existing.updated_at } : {};
      const bound = await tx.import.updateMany({
        where: {
          id: existing.id,
          merchant_id: merchantId,
          status: existing.status,
          ...activeClaim,
        },
        data: { idempotency_key: key, ...activeClaim },
      });
      if (bound.count) return { ...existing, idempotency_key: key };
      // A worker claimed or completed the import after the read. Bind the alias independently.
    }
    await tx.$executeRaw`INSERT INTO import_replay_keys (merchant_id, idempotency_key, import_id)
     VALUES (${merchantId}::uuid, ${key}, ${existing.id}::uuid)`;
  }
  return existing;
}
