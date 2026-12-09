import { createHash } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma, type RawSourceFile } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import type { RawImport, RawSourceType } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
import { scanBufferForMalware } from '../imports/import-file';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { StorageService } from '../storage/storage.service';
import {
  assertRawImportId,
  listInput,
  maskFileName,
  notFound,
  type UploadInput,
} from './raw-import-input';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { canReadSourceType } from './raw-import-source-access';

export type UploadContext = { actor: ActorContext; correlationId: string; clientIp: string };

/** API view: the storage location and tenant stay internal. */
function view({ merchant_id: _m, storage_path: _p, ...row }: RawSourceFile): RawImport {
  return {
    ...row,
    source_type: row.source_type as RawSourceType,
    created_at: row.created_at.toISOString(),
  };
}

function duplicateResult(row: RawSourceFile, permissions: ReadonlySet<string>) {
  if (!canReadSourceType(permissions, row.source_type)) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Bạn không có quyền xem thông tin tệp nguồn đơn hàng'
    );
  }
  return { raw_import: view(row), duplicate: true };
}

@Injectable()
export class RawImportsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  /** D6–D9: store once per tenant, type and checksum; a repeat returns the held record. */
  async upload(
    input: UploadInput & { bytes: Buffer },
    ctx: UploadContext & { permissions: ReadonlySet<string> }
  ) {
    const merchantId = ctx.actor.merchantId;
    this.scan(input.bytes);
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const key = { merchant_id: merchantId, source_type: input.sourceType, sha256 };
    const held = await this.findDuplicate(key);
    if (held) return duplicateResult(held, ctx.permissions);

    // D7: the extension is part of the key, so a racing upload of the same bytes as .csv and
    // .xlsx never rewrites the winner's object with another content type.
    const extension = input.fileName.split('.').pop()!.toLowerCase();
    let storagePath: string;
    try {
      storagePath = await this.storage.putObject(
        `raw-imports/${merchantId}/${input.sourceType}/${sha256}.${extension}`,
        input.bytes,
        input.contentType,
        { sha256 }
      );
    } catch {
      throw new CanonicalApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'STORAGE_UNAVAILABLE',
        'Không thể lưu tệp lúc này, vui lòng thử lại',
        true
      );
    }
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.rawSourceFile.create({
          data: {
            ...key,
            file_name: input.fileName,
            content_type: input.contentType,
            size_bytes: input.bytes.length,
            storage_path: storagePath,
            uploaded_by_user_id: ctx.actor.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: ctx.actor.userId,
            actor: ctx.actor.role ?? null,
            action: 'RAW_IMPORT_UPLOADED',
            entity_type: 'raw_source_file',
            entity_id: created.id,
            reason: auditCorrelationReason(ctx.correlationId),
            ip_address: createHash('sha256').update(ctx.clientIp).digest('hex').slice(0, 16),
            new_value: {
              source_type: input.sourceType,
              size_bytes: input.bytes.length,
              sha256,
              file_name: maskFileName(input.fileName),
            },
          },
        });
        return created;
      });
      return { raw_import: view(row), duplicate: false };
    } catch (err) {
      // A concurrent identical upload won the unique key; its object has its own key (D7).
      const winner =
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
          ? await this.findDuplicate(key)
          : null;
      if (winner) return duplicateResult(winner, ctx.permissions);
      throw err;
    }
  }

  /** P1-3: rows of a source type the caller may not read are left out, never masked. */
  async list(
    merchantId: string,
    query: Record<string, unknown>,
    readableTypes: readonly RawSourceType[]
  ) {
    const { sourceType, limit, offset } = listInput(query);
    const types = sourceType ? readableTypes.filter((t) => t === sourceType) : [...readableTypes];
    if (types.length === 0) return { items: [], has_more: false };
    const rows = await this.prisma.rawSourceFile.findMany({
      where: { merchant_id: merchantId, source_type: { in: types } },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: limit + 1,
    });
    return { items: rows.slice(0, limit).map(view), has_more: rows.length > limit };
  }

  async get(merchantId: string, id: string, readableTypes: readonly RawSourceType[]) {
    assertRawImportId(id);
    const row = await this.prisma.rawSourceFile.findFirst({
      where: { id, merchant_id: merchantId, source_type: { in: [...readableTypes] } },
    });
    if (!row) throw notFound();
    return { raw_import: view(row) };
  }

  private findDuplicate(key: Prisma.RawSourceFileMerchant_idSource_typeSha256CompoundUniqueInput) {
    return this.prisma.rawSourceFile.findUnique({ where: { merchant_id_source_type_sha256: key } });
  }

  /** D4: reuse the COM-04 signature scan; fail closed when scanning is switched off. */
  private scan(bytes: Buffer) {
    if (!this.config.MALWARE_SCANNER_ENABLED) {
      throw new CanonicalApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'MALWARE_SCANNER_UNAVAILABLE',
        'Không thể kiểm tra mã độc cho tệp lúc này. Vui lòng thử lại sau.',
        true
      );
    }
    if (!scanBufferForMalware(bytes).safe) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'MALWARE_DETECTED',
        'Tệp có dấu hiệu nguy hiểm và không được lưu',
        false
      );
    }
  }
}
