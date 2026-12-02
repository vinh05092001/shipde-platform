import { HttpStatus } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { CreateExportJobDto } from './exports.dto';

export async function reserveExportJob(
  tx: Prisma.TransactionClient,
  job: Prisma.ExportJobUncheckedCreateInput & { id: string },
  dto: CreateExportJobDto,
  key?: string
): Promise<string | undefined> {
  if (key === undefined) {
    await tx.exportJob.create({ data: job, select: { id: true } });
    return;
  }
  if (!key.trim() || [...key].length > 255) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Idempotency-Key phải là chuỗi không trống và có tối đa 255 ký tự'
    );
  }
  const filters = Object.entries(dto.filters ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const hash = createHash('sha256')
    .update(JSON.stringify([dto.resource, dto.format, filters, dto.sync ?? true]))
    .digest('hex');
  // The unique index arbitrates concurrent inserts. Only its winner emits an audit and generates bytes.
  const insert = () => tx.$executeRaw`
    INSERT INTO export_jobs (id, merchant_id, user_id, resource, format, filters, rule_version,
                             expires_at, idempotency_key, request_hash)
    VALUES (${job.id}::uuid, ${job.merchant_id}::uuid, ${job.user_id}::uuid, ${job.resource},
            ${job.format}, ${JSON.stringify(job.filters)}::jsonb, ${job.rule_version},
            ${job.expires_at}, ${key}, ${hash})
    ON CONFLICT (merchant_id, idempotency_key) DO NOTHING`;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await insert()) return;
    const [stored] = await tx.$queryRaw<{ id: string; request_hash: string }[]>`
    SELECT id, request_hash FROM export_jobs
    WHERE merchant_id = ${job.merchant_id}::uuid AND idempotency_key = ${key}`;
    // Retention cleanup can delete the winning row between the insert and this lookup.
    if (!stored) continue;
    if (stored.request_hash !== hash) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key đã được sử dụng với nội dung yêu cầu khác'
      );
    }
    return stored.id;
  }
  throw new CanonicalApiException(
    HttpStatus.GONE,
    'EXPORT_EXPIRED',
    'Tác vụ xuất dữ liệu đã hết hạn'
  );
}
