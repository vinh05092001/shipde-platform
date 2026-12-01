import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  BulkItemStatus,
  type BulkActionItemResult,
  type BulkActionResponseData,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ValidatedBulkActionDto } from './bulk.dto';
import { authorizeUser, type BulkActor } from './bulk-user.executor';

function requestHash(dto: ValidatedBulkActionDto, ids: string[]) {
  const payload = JSON.stringify({
    entity_type: dto.entity_type,
    action: dto.action,
    ids: [...ids].sort(),
    params: dto.params || {},
    confirm: dto.confirm || false,
  });
  return createHash('sha256').update(payload).digest('hex');
}

/** Serializes bulk and single-user status changes for one tenant (BR-USR-01). */
export async function lockMerchant(tx: Prisma.TransactionClient, merchantId: string) {
  await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
}

export async function reserveBatch(
  tx: Prisma.TransactionClient,
  actor: { merchantId: string; userId: string },
  dto: ValidatedBulkActionDto,
  ids: string[],
  key?: string
): Promise<{ id: string; cached?: BulkActionResponseData }> {
  if (!key) return { id: randomUUID() };
  const merchant_id = actor.merchantId;
  const batch = await tx.bulkActionBatch.findUnique({
    where: { merchant_id_idempotency_key: { merchant_id, idempotency_key: key } },
  });
  const hash = requestHash(dto, ids);
  if (batch) {
    // Older hashes include the submitted UUID case and duplicate count.
    if (batch.request_hash !== hash && batch.request_hash !== requestHash(dto, dto.ids)) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'IDEMPOTENCY_CONFLICT',
        'Khóa xử lý trùng lặp (Idempotency-Key) đã được sử dụng với nội dung yêu cầu khác',
        false,
        'Vui lòng tạo khóa idempotency mới cho mỗi yêu cầu thay đổi'
      );
    }
    return {
      id: batch.id,
      cached:
        batch.status === 'IN_PROGRESS'
          ? undefined
          : (batch.results as unknown as BulkActionResponseData),
    };
  }
  const id = randomUUID();
  await tx.bulkActionBatch.create({
    data: {
      id,
      merchant_id,
      entity_type: dto.entity_type,
      action: dto.action,
      idempotency_key: key,
      request_hash: hash,
      status: 'IN_PROGRESS',
      total_count: ids.length,
      success_count: 0,
      failure_count: 0,
      results: {},
      created_by: actor.userId,
    },
  });
  return { id };
}

export async function replayItems(
  tx: Prisma.TransactionClient,
  actor: BulkActor,
  cached: BulkActionResponseData
) {
  const results: BulkActionItemResult[] = [];
  for (const item of cached.results) {
    const user = await tx.user.findFirst({
      where: { id: item.id, merchant_id: actor.merchantId },
      select: { store_scopes: true, warehouse_scopes: true },
    });
    const authorized = authorizeUser(actor, item.id, user);
    results.push('failure' in authorized ? authorized.failure : item);
  }
  return results;
}

export function batchResult(
  id: string,
  dto: ValidatedBulkActionDto,
  results: BulkActionItemResult[]
): BulkActionResponseData {
  const succeeded_ids = results
    .filter((item) => item.status === BulkItemStatus.SUCCEEDED)
    .map((item) => item.id);
  const failed_ids = results
    .filter((item) => item.status === BulkItemStatus.FAILED)
    .map((item) => item.id);
  return {
    batch_id: id,
    entity_type: dto.entity_type,
    action: dto.action,
    total_count: results.length,
    success_count: succeeded_ids.length,
    failure_count: failed_ids.length,
    is_partial_failure: succeeded_ids.length > 0 && failed_ids.length > 0,
    results,
    succeeded_ids,
    failed_ids,
  };
}

export function finishBatch(
  tx: Prisma.TransactionClient,
  merchantId: string,
  data: BulkActionResponseData
) {
  const { total_count, success_count, failure_count } = data;
  return tx.bulkActionBatch.update({
    where: { id: data.batch_id, merchant_id: merchantId },
    data: {
      status:
        failure_count === 0 ? 'COMPLETED' : success_count === 0 ? 'FAILED' : 'PARTIAL_FAILURE',
      total_count,
      success_count,
      failure_count,
      results: data as unknown as Prisma.InputJsonObject,
    },
  });
}
