import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
import type { FormattedAttachment } from '@shipde/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from '../auth/auth.service';
import type { UploadAttachmentDto } from './attachments.dto';

type IntentData = Prisma.AttachmentOrphanCleanupUncheckedCreateInput;
type Receipt = {
  request_hash: string;
  result: FormattedAttachment | null;
  status: string;
  error_code: string | null;
};

export function requestIdentity(body: UploadAttachmentDto, header?: string) {
  if (header === undefined) return;
  const key = header.trim();
  if (!key || key.length > 128)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Idempotency-Key phải có độ dài từ 1 đến 128 ký tự.'
    );
  const json = JSON.stringify(body, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]])
        )
      : value
  );
  return { key, hash: createHash('sha256').update(json).digest('hex') };
}

type Identity = NonNullable<ReturnType<typeof requestIdentity>>;
function receipt(db: Prisma.TransactionClient, merchant: string, identity: Identity) {
  return db.$queryRaw<
    Receipt[]
  >`SELECT request_hash, result, status, error_code FROM attachment_orphan_cleanups
    WHERE merchant_id=${merchant}::uuid AND idempotency_key=${identity.key}`;
}

async function replay(
  db: Prisma.TransactionClient,
  merchant: string,
  identity: Identity,
  row: Receipt
) {
  if (row.request_hash !== identity.hash)
    throw new CanonicalApiException(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key đã được dùng cho yêu cầu khác.'
    );
  // The reservation commits before S3 I/O. A concurrent retry can wait for its owner.
  for (let attempt = 0; row.status === 'PENDING' && attempt < 20; attempt++) {
    await delay(100);
    [row] = await receipt(db, merchant, identity);
  }
  if (row.result) return row.result;
  // A failed key is final: retrying it cannot succeed, so ask for a new key.
  if (row.error_code === 'STORAGE_UNAVAILABLE') throw storageUnavailable(false);
  if (row.error_code === 'UPLOAD_FAILED') throw uploadFailed(false);
  throw new CanonicalApiException(503, 'UPLOAD_PENDING', 'Yêu cầu tải lên đang chờ xử lý.', true);
}

const newKey = 'Tải lại tệp với Idempotency-Key mới.';
export function storageUnavailable(retryable = true) {
  return new CanonicalApiException(
    503,
    'STORAGE_UNAVAILABLE',
    'Không thể lưu trữ tệp tin vào hệ thống lưu trữ đối tượng S3. Vui lòng thử lại sau.',
    retryable,
    retryable ? 'Thử lại sau ít phút.' : newKey
  );
}
export function uploadFailed(retryable = true) {
  return new CanonicalApiException(
    500,
    'UPLOAD_FAILED',
    'Không thể lưu thông tin tệp đính kèm và nhật ký kiểm toán. Vui lòng thử lại.',
    retryable,
    retryable ? undefined : newKey
  );
}

export async function existingReceipt(db: PrismaService, merchant: string, identity?: Identity) {
  if (!identity) return;
  const [row] = await receipt(db, merchant, identity);
  if (row) return replay(db, merchant, identity, row);
}

export async function reserveUpload(
  db: PrismaService,
  data: IntentData,
  identity?: Identity
): Promise<{ id: string } | { cached: FormattedAttachment }> {
  if (!identity) return db.attachmentOrphanCleanup.create({ data });
  const merchant = data.merchant_id;
  const reserved = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM merchants WHERE id=${merchant}::uuid FOR NO KEY UPDATE`;
    const [row] = await receipt(tx, merchant, identity);
    if (row) return { row };
    const { id } = await tx.attachmentOrphanCleanup.create({ data });
    await tx.$executeRaw`UPDATE attachment_orphan_cleanups SET idempotency_key=${identity.key},request_hash=${identity.hash}
      WHERE merchant_id=${merchant}::uuid AND id=${id}::uuid`;
    return { id };
  });
  if (reserved.row) return { cached: await replay(db, merchant, identity, reserved.row) };
  return { id: reserved.id! };
}

export async function saveReceipt(
  tx: Prisma.TransactionClient,
  merchant: string,
  id: string,
  result: FormattedAttachment
) {
  await tx.$executeRaw`UPDATE attachment_orphan_cleanups SET result=${JSON.stringify(result)}::jsonb
  WHERE merchant_id=${merchant}::uuid AND id=${id}::uuid`;
}

export function recordFailure(
  db: PrismaService,
  merchant: string,
  id: string,
  status: string,
  code: string
) {
  return db.$executeRaw`UPDATE attachment_orphan_cleanups SET status=${status},error_code=${code},updated_at=CURRENT_TIMESTAMP
  WHERE merchant_id=${merchant}::uuid AND id=${id}::uuid AND status IN ('PENDING','ORPHANED')`;
}

export async function claimRollback(db: PrismaService, merchant: string, id: string) {
  const changed = await db.attachmentOrphanCleanup.updateMany({
    where: { merchant_id: merchant, id, status: 'PENDING' },
    data: { status: 'ORPHANED' },
  });
  return changed.count === 1;
}
