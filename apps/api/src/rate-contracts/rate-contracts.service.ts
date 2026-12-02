import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type RateContractDocument } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { maskAttachmentAuditObject } from '../attachments/upload-audit';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { StorageService } from '../storage/storage.service';
import { discardObject, objectKey, reserveObject } from './rate-contract-file';
import { type ListInput, type RegisterInput, uuid } from './rate-contract-input';

type AccountFilter = { in: string[] } | undefined;
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

const versionExists = () =>
  new CanonicalApiException(409, 'CONTRACT_VERSION_EXISTS', 'Phiên bản hợp đồng đã tồn tại');

function notFound(code: string): never {
  throw new CanonicalApiException(404, code, 'Không tìm thấy trong phạm vi của bạn');
}

/** Closed projection: storage bucket, key, request hash and idempotency key never leave the API. */
export function view(row: RateContractDocument) {
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    title: row.title,
    version: row.version,
    effective_from: day(row.effective_from),
    effective_to: day(row.effective_to),
    status: row.status,
    file: {
      file_name: row.file_name,
      mime_type: row.mime_type,
      size_bytes: row.file_size,
      checksum_sha256: row.checksum_sha256,
      scan_status: row.scan_status,
    },
    uploaded_by: row.uploaded_by,
    created_at: row.created_at.toISOString(),
  };
}

@Injectable()
export class RateContractsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  /** D2: owners see every account; others only their carrier-account grants. Empty denies. */
  private async accountFilter(actor: ActorContext): Promise<AccountFilter> {
    const user = await this.prisma.user.findFirst({
      where: { id: actor.userId, merchant_id: actor.merchantId },
      select: { role: true, custom_role_id: true, carrier_account_scopes: true },
    });
    if (!user || user.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền trong phạm vi này');
    if (user.role === 'OWNER' && !user.custom_role_id) return undefined;
    if (user.carrier_account_scopes.includes('*')) return undefined;
    return {
      in: user.carrier_account_scopes.filter((s) => uuid.test(s)).map((s) => s.toLowerCase()),
    };
  }

  async list(actor: ActorContext, q: ListInput) {
    const scope = await this.accountFilter(actor);
    const rows = await this.prisma.rateContractDocument.findMany({
      where: {
        merchant_id: actor.merchantId,
        AND: [{ carrier_account_id: scope }, { carrier_account_id: q.carrier_account_id }],
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.page_size,
      take: q.page_size,
    });
    return rows.map(view);
  }

  async get(actor: ActorContext, id: string) {
    const scope = await this.accountFilter(actor);
    const row = await this.prisma.rateContractDocument.findFirst({
      where: { id, merchant_id: actor.merchantId, carrier_account_id: scope },
    });
    if (!row) notFound('RATE_CONTRACT_DOCUMENT_NOT_FOUND');
    return view(row);
  }

  /** Same key and body replays the stored document; a changed body is a conflict. */
  private async replay(actor: ActorContext, key: string, hash: string, scope: AccountFilter) {
    const row = await this.prisma.rateContractDocument.findUnique({
      where: {
        merchant_id_idempotency_key: { merchant_id: actor.merchantId, idempotency_key: key },
      },
    });
    if (!row) return null;
    // Scope first: an out-of-scope key answers like a fresh key, never revealing its use (D2).
    if (scope && !scope.in.includes(row.carrier_account_id)) notFound('CARRIER_ACCOUNT_NOT_FOUND');
    if (row.request_hash !== hash)
      throw new CanonicalApiException(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key đã được dùng');
    return view(row);
  }

  /** A concurrent request won: the same key replays, otherwise the version label is taken. */
  private async replayOrConflict(actor: ActorContext, key: string, hash: string, s: AccountFilter) {
    const raced = await this.replay(actor, key, hash, s);
    if (raced) return { data: raced, replayed: true };
    throw versionExists();
  }

  /** A lost cleanup claim means the document transaction committed: return its row. */
  private async committed(merchant: string, id: string, err: unknown) {
    const row = await this.prisma.rateContractDocument.findFirst({
      where: { id, merchant_id: merchant },
    });
    if (!row) throw err;
    return { data: view(row), replayed: false };
  }

  async register(actor: ActorContext, input: RegisterInput, key: string, correlationId: string) {
    const merchant = actor.merchantId;
    const scope = await this.accountFilter(actor);
    const replayed = await this.replay(actor, key, input.request_hash, scope);
    if (replayed) return { data: replayed, replayed: true };
    const { intent, file } = input;
    const account = await this.prisma.carrierAccount.findFirst({
      where: { merchant_id: merchant, id: intent.carrier_account_id, AND: [{ id: scope }] },
      select: { id: true },
    });
    if (!account) notFound('CARRIER_ACCOUNT_NOT_FOUND');
    if (await this.versionTaken(merchant, intent.carrier_account_id, intent.version))
      return this.replayOrConflict(actor, key, input.request_hash, scope);

    const id = randomUUID();
    const bucket = this.config.S3_BUCKET;
    const storageKey = objectKey(merchant, id, file.sha);
    const reserved = await reserveObject(this.prisma, merchant, storageKey, bucket, correlationId);
    try {
      await this.storage.putObject(storageKey, file.bytes, 'application/pdf');
    } catch {
      await discardObject(
        this.prisma,
        this.storage,
        merchant,
        reserved.id,
        storageKey,
        bucket
      ).catch(() => undefined);
      throw new CanonicalApiException(503, 'STORAGE_UNAVAILABLE', 'Kho lưu trữ tạm lỗi', true);
    }
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.rateContractDocument.create({
          data: {
            id,
            merchant_id: merchant,
            ...intent,
            status: 'DRAFT',
            file_name: file.file_name,
            mime_type: 'application/pdf',
            file_size: file.bytes.length,
            checksum_sha256: file.sha,
            storage_bucket: bucket,
            storage_key: storageKey,
            scan_status: 'HEURISTIC_PASSED',
            uploaded_by: actor.userId,
            idempotency_key: key,
            request_hash: input.request_hash,
          },
        });
        await tx.auditLog.create({
          data: {
            merchant_id: merchant,
            user_id: actor.userId,
            actor: actor.userId,
            action: 'RATE_CONTRACT_DOCUMENT_REGISTERED',
            entity_type: 'RATE_CONTRACT_DOCUMENT',
            entity_id: id,
            // Only the free-text label is masked; validated ids, dates and hashes stay exact (D8).
            new_value: {
              carrier_account_id: created.carrier_account_id,
              ...(maskAttachmentAuditObject({ version: created.version }) as { version: string }),
              effective_from: day(created.effective_from),
              effective_to: day(created.effective_to),
              status: created.status,
              size_bytes: created.file_size,
              checksum_sha256: created.checksum_sha256,
            },
            reason: `correlation_id:${correlationId}`,
          },
        });
        // D6: the commit owns the object only if cleanup has not claimed the reservation first.
        const owned = await tx.attachmentOrphanCleanup.updateMany({
          where: { id: reserved.id, merchant_id: merchant, status: 'PENDING' },
          data: { status: 'DONE' },
        });
        if (owned.count !== 1) throw new Error('rate contract reservation already claimed');
        return created;
      });
      return { data: view(row), replayed: false };
    } catch (err) {
      // D6: claim the reservation before deleting. A lost claim means the commit won (even one
      // whose acknowledgement was lost); if the claim cannot run, the object stays PENDING.
      const discarded = await discardObject(
        this.prisma,
        this.storage,
        merchant,
        reserved.id,
        storageKey,
        bucket
      ).catch(() => {
        throw err;
      });
      if (!discarded) return this.committed(merchant, id, err);
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err;
      return this.replayOrConflict(actor, key, input.request_hash, scope);
    }
  }

  private async versionTaken(merchant: string, account: string, version: string) {
    const where = { merchant_id: merchant, carrier_account_id: account, version };
    return (await this.prisma.rateContractDocument.count({ where })) > 0;
  }
}
