import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma, type RateContractDocument } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { maskAttachmentAuditObject } from '../attachments/upload-audit';
import { APP_CONFIG } from '../config.token';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import { assertLiveSession, readTrackingActor } from '../tracking/tracking-actor';
import { discardObject, objectKey, reserveObject } from './rate-contract-file';
import { type ListInput, type RegisterInput, uuid } from './rate-contract-input';

type AccountFilter = { in: string[] } | undefined;
type Tx = Prisma.TransactionClient;
const VIEW = Permission.RECONCILIATION_VIEW_CONTRACT_RATES;
const AUTHOR = Permission.RECONCILIATION_AUTHOR_RATE_POLICY;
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
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D2: owners see every account; others only their carrier-account grants. Empty denies. */
  private async accountFilter(tx: Tx, actor: ActorContext): Promise<AccountFilter> {
    const user = await tx.user.findFirst({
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

  private readScoped<T>(
    actor: ActorContext,
    permission: string,
    read: (tx: Tx, scope: AccountFilter) => Promise<T>
  ) {
    return inScopeSnapshot(this.prisma, async (tx) => {
      const { actor: live } = await readTrackingActor(
        tx,
        this.rbac,
        actor,
        permission,
        'Không có quyền trong phạm vi này'
      );
      return read(tx, await this.accountFilter(tx, live));
    });
  }

  list(actor: ActorContext, q: ListInput) {
    return this.readScoped(actor, VIEW, async (tx, scope) => {
      const rows = await tx.rateContractDocument.findMany({
        where: {
          merchant_id: actor.merchantId,
          AND: [{ carrier_account_id: scope }, { carrier_account_id: q.carrier_account_id }],
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.page_size,
        take: q.page_size,
      });
      return rows.map(view);
    });
  }

  get(actor: ActorContext, id: string) {
    return this.readScoped(actor, VIEW, async (tx, scope) => {
      const row = await tx.rateContractDocument.findFirst({
        where: { id, merchant_id: actor.merchantId, carrier_account_id: scope },
      });
      if (!row) notFound('RATE_CONTRACT_DOCUMENT_NOT_FOUND');
      return view(row);
    });
  }

  private async requireAccount(tx: Tx, merchant: string, id: string, scope: AccountFilter) {
    const account = await tx.carrierAccount.findFirst({
      where: { merchant_id: merchant, id, AND: [{ id: scope }] },
      select: { id: true },
    });
    if (!account) notFound('CARRIER_ACCOUNT_NOT_FOUND');
  }

  /** The key, version and account grant are read together, including after a unique conflict. */
  private checkRegistration(actor: ActorContext, input: RegisterInput, key: string) {
    return this.readScoped(actor, AUTHOR, async (tx, scope) => {
      const merchant = actor.merchantId;
      const { carrier_account_id, version } = input.intent;
      const row = await tx.rateContractDocument.findUnique({
        where: {
          merchant_id_idempotency_key: { merchant_id: merchant, idempotency_key: key },
        },
      });
      if (row) {
        if (scope && !scope.in.includes(row.carrier_account_id))
          notFound('CARRIER_ACCOUNT_NOT_FOUND');
        if (row.request_hash !== input.request_hash)
          throw new CanonicalApiException(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency-Key đã được dùng'
          );
        return view(row);
      }
      await this.requireAccount(tx, merchant, carrier_account_id, scope);
      const where = { merchant_id: merchant, carrier_account_id, version };
      if ((await tx.rateContractDocument.count({ where })) > 0) throw versionExists();
      return null;
    });
  }

  async register(actor: ActorContext, input: RegisterInput, key: string, correlationId: string) {
    const merchant = actor.merchantId;
    const replayed = await this.checkRegistration(actor, input, key);
    if (replayed) return { data: replayed, replayed: true };
    const { intent, file } = input;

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
      const row = await inScopeSnapshot(this.prisma, async (tx) => {
        const { actorSnapshot } = await this.rbac.lockAndAuthorizeActor(tx, actor, [AUTHOR]);
        await assertLiveSession(tx, actorSnapshot);
        const scope = await this.accountFilter(tx, actorSnapshot);
        await this.requireAccount(tx, merchant, intent.carrier_account_id, scope);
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
      if (err instanceof CanonicalApiException) throw err;
      if (!discarded) {
        return this.readScoped(actor, AUTHOR, async (tx, scope) => {
          await this.requireAccount(tx, merchant, intent.carrier_account_id, scope);
          const row = await tx.rateContractDocument.findFirst({
            where: { id, merchant_id: merchant, carrier_account_id: intent.carrier_account_id },
          });
          if (!row) throw err;
          return { data: view(row), replayed: false };
        });
      }
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err;
      const raced = await this.checkRegistration(actor, input, key);
      if (!raced) throw versionExists();
      return { data: raced, replayed: true };
    }
  }
}
