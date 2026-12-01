import { Injectable, Inject, HttpStatus } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  BulkEntityType,
  BulkActionType,
  BulkItemStatus,
  BulkActionItemResult,
  BulkActionResponseData,
  BulkActionResponse,
} from '@shipde/contracts';
import { redactSensitiveData, resolveBulkActionMaxItems } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { maskIdentifier } from '../invitations/invitations.service';
import { ValidatedBulkActionDto, validateBulkIdempotencyKey } from './bulk.dto';
import { SessionService } from '../session/session.service';
import { isActiveStatus } from '@shipde/contracts';

/**
 * Escapes a cell value for RFC 4180 CSV compliance.
 */
function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const raw = String(val);
  // Quote spreadsheet formulas as text before RFC 4180 escaping. Also cover
  // whitespace-prefixed formulas and cells beginning with tab/line breaks.
  const str = /^(?:[\t\r\n]|\s*[=+\-@])/.test(raw) ? "'" + raw : raw;
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Builds RFC 4180 CSV string from headers and row objects.
 */
function buildCsvString(headers: string[], rows: Record<string, unknown>[]): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const rowLines = rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(','));
  return [headerLine, ...rowLines].join('\r\n');
}

function scopesOverlap(granted: string[], target: string[]): boolean {
  return (
    granted.length > 0 &&
    target.length > 0 &&
    (granted.includes('*') || target.some((scope) => granted.includes(scope)))
  );
}

/** Masks audit values recursively, including PII embedded in free-form text. */
function maskAuditMetadata(value: unknown): unknown {
  const redacted = redactSensitiveData(value);
  if (typeof redacted === 'string') {
    return redacted
      .replace(/[A-Z0-9._%+*-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (email) => maskIdentifier(email))
      .replace(/(?<![\w*])(?:0|\+?84)(?:[ .()-]?\d){9}(?![\w*])/g, (phone) =>
        maskIdentifier(phone.replace(/[ .()-]/g, ''))
      );
  }
  if (Array.isArray(redacted)) return redacted.map(maskAuditMetadata);
  if (redacted && typeof redacted === 'object') {
    return Object.fromEntries(
      Object.entries(redacted).map(([key, entry]) => {
        // Free-form identity/address/code fields can contain opaque PII or bank
        // details of any type; pattern matching cannot make them safe for audit.
        if (/reason|name|code|address|bank|account_number/i.test(key)) {
          return [key, '[REDACTED]'];
        }
        if (key.endsWith('_scopes')) {
          // Legacy scope codes are free-form and may themselves contain PII.
          // Preserve only structural identifiers; never log the raw code text.
          const scopes = Array.isArray(entry)
            ? entry.map((scope) =>
                typeof scope === 'string' &&
                (scope === '*' || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(scope))
                  ? scope
                  : '[REDACTED]'
              )
            : '[REDACTED]';
          return [key, scopes];
        }
        const original = (value as Record<string, unknown>)[key];
        // Keep the shared identifier mask for dedicated PII fields.
        const masked =
          /email|phone/i.test(key) && typeof original === 'string'
            ? maskIdentifier(redactSensitiveData(original) as string)
            : maskAuditMetadata(entry);
        return [key, masked];
      })
    );
  }
  return redacted;
}

/**
 * Parses RFC 4180 CSV text into complete records. Each record retains its raw
 * source span (excluding the record terminator) so authorization filtering can
 * re-emit kept records verbatim. Quoted fields containing commas, doubled
 * quotes and embedded line breaks stay inside a single record.
 */
export function parseCsvRecords(csv: string): { cells: string[]; raw: string }[] {
  const records: { cells: string[]; raw: string }[] = [];
  const length = csv.length;
  let i = 0;
  while (i < length) {
    const recordStart = i;
    const cells: string[] = [];
    for (;;) {
      let cell = '';
      if (i < length && csv[i] === '"') {
        i += 1;
        while (i < length) {
          if (csv[i] === '"') {
            if (i + 1 < length && csv[i + 1] === '"') {
              cell += '"';
              i += 2;
              continue;
            }
            i += 1;
            break;
          }
          cell += csv[i];
          i += 1;
        }
      } else {
        while (i < length && csv[i] !== ',' && csv[i] !== '\r' && csv[i] !== '\n') {
          cell += csv[i];
          i += 1;
        }
      }
      cells.push(cell);
      if (i < length && csv[i] === ',') {
        i += 1;
        continue;
      }
      const recordEnd = i;
      if (i + 1 < length && csv[i] === '\r' && csv[i + 1] === '\n') {
        i += 2;
      } else if (i < length && (csv[i] === '\n' || csv[i] === '\r')) {
        i += 1;
      }
      records.push({ cells, raw: csv.slice(recordStart, recordEnd) });
      break;
    }
  }
  return records;
}

@Injectable()
export class BulkService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbacService: RbacService,
    @Inject(SessionService) private readonly sessionService: SessionService
  ) {}

  /**
   * Computes a deterministic SHA-256 hash of the request content for idempotency validation.
   */
  private computeRequestHash(dto: ValidatedBulkActionDto, legacy = false): string {
    const sortedIds = legacy
      ? [...dto.ids].sort()
      : [...new Set(dto.ids.map((id) => id.trim().toLowerCase()))].sort();
    const payload = JSON.stringify({
      entity_type: dto.entity_type,
      action: dto.action,
      ids: sortedIds,
      params: dto.params || {},
      confirm: dto.confirm || false,
    });
    return createHash('sha256').update(payload).digest('hex');
  }

  /**
   * Enforces server-side permissions for the requested entity type.
   */
  private async assertActorEntityPermission(
    actor: ActorContext,
    entityType: BulkEntityType
  ): Promise<void> {
    let requiredPermission: string;
    switch (entityType) {
      case BulkEntityType.USERS:
        requiredPermission = 'iam:manage_users';
        break;
      case BulkEntityType.BRANCHES:
      case BulkEntityType.WAREHOUSES:
        requiredPermission = 'iam:shop_config';
        break;
      default:
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'UNSUPPORTED_BULK_ENTITY',
          `Loại thực thể '${entityType}' không được hỗ trợ`
        );
    }

    const hasPerm = await this.rbacService.actorHasPermissions(actor, [requiredPermission]);
    if (!hasPerm) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        `Bạn không có quyền thực hiện tác vụ hàng loạt trên thực thể ${entityType} (yêu cầu quyền ${requiredPermission})`
      );
    }
  }

  /**
   * Revalidates caller's current resource authorization before disclosing cached/replayed results.
   * Prevents unauthorized data disclosure when an actor replays a previously executed batch (Finding 2).
   */
  private async revalidateCachedReplay(
    tx: any,
    merchantId: string,
    actor: ActorContext,
    dto: ValidatedBulkActionDto,
    cachedData: BulkActionResponseData
  ): Promise<BulkActionResponseData> {
    const actorUser = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: merchantId },
      select: {
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
        role: true,
      },
    });

    const actorStoreScopes: string[] = actorUser?.store_scopes || [];
    const actorWarehouseScopes: string[] = actorUser?.warehouse_scopes || [];
    const hasWildcardStore = actorStoreScopes.includes('*');
    const hasWildcardWarehouse = actorWarehouseScopes.includes('*');

    const authorizedResults: BulkActionItemResult[] = [];

    for (const item of cachedData.results) {
      let isAllowed = false;
      let errorCode = 'SCOPE_FORBIDDEN';
      let forbiddenMsg = 'Bạn không có quyền truy cập thực thể này';

      switch (dto.entity_type) {
        case BulkEntityType.USERS: {
          const targetUser = await tx.user.findFirst({
            where: { id: item.id, merchant_id: merchantId },
            select: { store_scopes: true, warehouse_scopes: true },
          });

          if (!targetUser) {
            isAllowed = false;
            errorCode = 'ITEM_NOT_FOUND';
            forbiddenMsg = 'Người dùng không tồn tại hoặc không thuộc cửa hàng của bạn';
          } else {
            const targetStoreScopes: string[] = targetUser.store_scopes || [];
            const targetWarehouseScopes: string[] = targetUser.warehouse_scopes || [];

            const storeOk = scopesOverlap(actorStoreScopes, targetStoreScopes);
            const warehouseOk = scopesOverlap(actorWarehouseScopes, targetWarehouseScopes);

            if (!storeOk) {
              forbiddenMsg =
                'Bạn không có quyền quản lý người dùng ngoài phạm vi chi nhánh được phân công';
            } else if (!warehouseOk) {
              forbiddenMsg =
                'Bạn không có quyền quản lý người dùng ngoài phạm vi kho hàng được phân công';
            } else {
              isAllowed = true;
            }
          }
          break;
        }

        case BulkEntityType.BRANCHES: {
          const branch = await tx.branch.findFirst({
            where: { id: item.id, merchant_id: merchantId },
            select: { id: true, code: true },
          });
          if (!branch) {
            errorCode = 'ITEM_NOT_FOUND';
            forbiddenMsg = 'Chi nhánh không tồn tại hoặc không thuộc cửa hàng của bạn';
          } else if (
            hasWildcardStore ||
            actorStoreScopes.includes(branch.id) ||
            actorStoreScopes.includes(branch.code)
          ) {
            isAllowed = true;
          } else {
            forbiddenMsg = 'Bạn không có quyền quản trị chi nhánh này';
          }
          break;
        }

        case BulkEntityType.WAREHOUSES: {
          const warehouse = await tx.warehouse.findFirst({
            where: { id: item.id, merchant_id: merchantId },
            select: { id: true, code: true },
          });
          if (!warehouse) {
            errorCode = 'ITEM_NOT_FOUND';
            forbiddenMsg = 'Kho hàng không tồn tại hoặc không thuộc cửa hàng của bạn';
          } else if (
            hasWildcardWarehouse ||
            actorWarehouseScopes.includes(warehouse.id) ||
            actorWarehouseScopes.includes(warehouse.code)
          ) {
            isAllowed = true;
          } else {
            forbiddenMsg = 'Bạn không có quyền quản trị kho hàng này';
          }
          break;
        }

        default:
          isAllowed = true;
          break;
      }

      if (isAllowed) {
        authorizedResults.push(item);
      } else {
        authorizedResults.push({
          id: item.id,
          status: BulkItemStatus.FAILED,
          error: {
            code: errorCode,
            message: forbiddenMsg,
          },
        });
      }
    }

    const succeededIds = authorizedResults
      .filter((r) => r.status === BulkItemStatus.SUCCEEDED)
      .map((r) => r.id);
    const failedIds = authorizedResults
      .filter((r) => r.status === BulkItemStatus.FAILED)
      .map((r) => r.id);
    const successCount = succeededIds.length;
    const failureCount = failedIds.length;
    const isPartialFailure = successCount > 0 && failureCount > 0;

    let sanitizedExportPayload = cachedData.export_payload;
    if (sanitizedExportPayload && typeof sanitizedExportPayload === 'string') {
      // Filter at complete CSV record level (not physical lines) so a forbidden
      // row with a quoted multiline field cannot leak continuation fragments.
      const records = parseCsvRecords(sanitizedExportPayload);
      const allowedIds = new Set(succeededIds.map((id) => id.trim().toLowerCase()));
      if (records.length > 0) {
        const filteredRecords = [records[0]];
        for (let i = 1; i < records.length; i++) {
          const record = records[i];
          if (record.cells.length === 1 && record.cells[0].trim() === '') continue;
          const firstCol = (record.cells[0] || '').trim().toLowerCase();
          if (firstCol && allowedIds.has(firstCol)) {
            filteredRecords.push(record);
          }
        }
        // Older cached exports also need formula-safe cells on disclosure.
        sanitizedExportPayload = filteredRecords
          .map((record) => record.cells.map(escapeCsvCell).join(','))
          .join('\r\n');
      }
    }

    return {
      ...cachedData,
      success_count: successCount,
      failure_count: failureCount,
      is_partial_failure: isPartialFailure,
      results: authorizedResults,
      succeeded_ids: succeededIds,
      failed_ids: failedIds,
      ...(sanitizedExportPayload !== undefined ? { export_payload: sanitizedExportPayload } : {}),
    };
  }

  /**
   * Main entrypoint for executing permission-aware bulk actions with per-item outcomes.
   */
  async executeBulkAction(
    merchantId: string,
    actor: ActorContext,
    dto: ValidatedBulkActionDto,
    clientIp: string,
    correlationId: string,
    idempotencyKeyHeader?: string
  ): Promise<BulkActionResponse> {
    // 1. Permission check
    await this.assertActorEntityPermission(actor, dto.entity_type);

    // 2. Transaction with tenant serialization lock (PostgreSQL FOR NO KEY UPDATE)
    const bodyKey = validateBulkIdempotencyKey(dto.idempotency_key);
    const headerKey = validateBulkIdempotencyKey(idempotencyKeyHeader, 'Idempotency-Key');
    const effectiveIdempotencyKey = bodyKey || headerKey;
    const requestHash = this.computeRequestHash(dto);
    const batchId = randomUUID();
    const uniqueIds = Array.from(new Set(dto.ids.map((id) => id.trim().toLowerCase())));

    return await this.prisma
      .$transaction(async (tx: any) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;

        let existingBatch: any = null;
        let isResumingCrashedBatch = false;

        if (effectiveIdempotencyKey) {
          existingBatch = await tx.bulkActionBatch.findUnique({
            where: {
              merchant_id_idempotency_key: {
                merchant_id: merchantId,
                idempotency_key: effectiveIdempotencyKey,
              },
            },
          });

          if (existingBatch) {
            // Previously stored hashes included UUID case and duplicate count.
            // Accept an exact legacy payload match, then apply the same current
            // scope checks; never infer equivalence from cached result contents.
            if (
              existingBatch.request_hash !== requestHash &&
              existingBatch.request_hash !== this.computeRequestHash(dto, true)
            ) {
              throw new CanonicalApiException(
                HttpStatus.CONFLICT,
                'IDEMPOTENCY_CONFLICT',
                'Khóa xử lý trùng lặp (Idempotency-Key) đã được sử dụng với nội dung yêu cầu khác',
                false,
                'Vui lòng tạo khóa idempotency mới cho mỗi yêu cầu thay đổi'
              );
            }

            if (existingBatch.status !== 'IN_PROGRESS') {
              const cachedData = existingBatch.results as unknown as BulkActionResponseData;
              const authorizedData = await this.revalidateCachedReplay(
                tx,
                merchantId,
                actor,
                dto,
                cachedData
              );
              return {
                data: authorizedData,
                meta: {
                  correlation_id: correlationId,
                  timestamp: new Date().toISOString(),
                },
              };
            }

            // Safe recovery under tenant exclusive lock (Finding 4)
            isResumingCrashedBatch = true;
          }
        }

        // 3. Retrieve actor's granted resource scopes for privilege checks
        const actorUser = await tx.user.findFirst({
          where: { id: actor.userId, merchant_id: merchantId },
          select: {
            store_scopes: true,
            warehouse_scopes: true,
            carrier_account_scopes: true,
            role: true,
          },
        });
        const actorStoreScopes = actorUser?.store_scopes || [];
        const actorWarehouseScopes = actorUser?.warehouse_scopes || [];
        const actorCarrierScopes = actorUser?.carrier_account_scopes || [];

        // 3b. Reserve upfront IN_PROGRESS batch before item execution (Finding 6,
        //     review round 5).  This ensures the idempotency key is claimed
        //     atomically under the tenant lock so a concurrent duplicate cannot
        //     begin its own execution window.
        if (!isResumingCrashedBatch && effectiveIdempotencyKey) {
          await tx.bulkActionBatch.create({
            data: {
              id: batchId,
              merchant_id: merchantId,
              entity_type: dto.entity_type,
              action: dto.action,
              idempotency_key: effectiveIdempotencyKey,
              request_hash: requestHash,
              status: 'IN_PROGRESS',
              total_count: uniqueIds.length,
              success_count: 0,
              failure_count: 0,
              results: {} as any,
              created_by: actor.userId,
            },
          });
        }

        // 4. Process items independently. Each item runs under its own PostgreSQL
        //    savepoint so a statement failure (constraint, audit insert, ...) aborts
        //    only that item's mutations and the shared transaction — including batch
        //    persistence — survives for the remaining items (BR-COM03-03).
        const results: BulkActionItemResult[] = [];
        const exportRows: Record<string, unknown>[] = [];
        let exportCsvHeaders: string[] = [];
        const supportsSavepoints = typeof tx.$executeRaw === 'function';

        for (let itemIndex = 0; itemIndex < uniqueIds.length; itemIndex++) {
          const targetId = uniqueIds[itemIndex];
          const savepointName = `bulk_item_sp_${itemIndex}`;
          const savepointActive = supportsSavepoints && /^bulk_item_sp_\d+$/.test(savepointName);
          try {
            if (savepointActive) {
              await tx.$executeRaw(Prisma.raw(`SAVEPOINT ${savepointName}`));
            }
            switch (dto.entity_type) {
              case BulkEntityType.USERS: {
                const itemOutcome = await this.executeUserItem(
                  tx,
                  merchantId,
                  actor,
                  actorStoreScopes,
                  actorWarehouseScopes,
                  actorCarrierScopes,
                  targetId,
                  dto.action,
                  dto.params,
                  clientIp,
                  String(actorUser?.role) === 'OWNER',
                  correlationId
                );
                results.push(itemOutcome.result);
                if (itemOutcome.exportRow) {
                  exportRows.push(itemOutcome.exportRow);
                  if (exportCsvHeaders.length === 0) {
                    exportCsvHeaders = Object.keys(itemOutcome.exportRow);
                  }
                }
                break;
              }
              case BulkEntityType.BRANCHES: {
                const itemOutcome = await this.executeBranchItem(
                  tx,
                  merchantId,
                  actor,
                  actorStoreScopes,
                  targetId,
                  dto.action,
                  clientIp
                );
                results.push(itemOutcome.result);
                if (itemOutcome.exportRow) {
                  exportRows.push(itemOutcome.exportRow);
                  if (exportCsvHeaders.length === 0) {
                    exportCsvHeaders = Object.keys(itemOutcome.exportRow);
                  }
                }
                break;
              }
              case BulkEntityType.WAREHOUSES: {
                const itemOutcome = await this.executeWarehouseItem(
                  tx,
                  merchantId,
                  actor,
                  actorWarehouseScopes,
                  targetId,
                  dto.action,
                  clientIp
                );
                results.push(itemOutcome.result);
                if (itemOutcome.exportRow) {
                  exportRows.push(itemOutcome.exportRow);
                  if (exportCsvHeaders.length === 0) {
                    exportCsvHeaders = Object.keys(itemOutcome.exportRow);
                  }
                }
                break;
              }
            }
          } catch (err: any) {
            if (savepointActive) {
              try {
                await tx.$executeRaw(Prisma.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`));
                await tx.$executeRaw(Prisma.raw(`RELEASE SAVEPOINT ${savepointName}`));
              } catch (recoveryErr: any) {
                // Savepoint recovery failed: the shared transaction is aborted
                // beyond recovery. Fail closed so the outer transaction rolls
                // back everything instead of reporting a false partial outcome.
                throw err instanceof Error ? err : recoveryErr;
              }
            }
            // Sanitize error: never expose raw database diagnostics (Prisma codes,
            // internal query details, failing-row contents) to the caller or into
            // durable replay data (Finding 3, review round 5).  Only known
            // CanonicalApiException codes are forwarded; everything else maps to
            // a generic INTERNAL_ERROR.
            const isSafeError = err instanceof CanonicalApiException;
            results.push({
              id: targetId,
              status: BulkItemStatus.FAILED,
              error: {
                code: isSafeError ? err.code || 'INTERNAL_ERROR' : 'INTERNAL_ERROR',
                message: isSafeError
                  ? err.message || 'Lỗi không xác định khi xử lý mục này'
                  : 'Lỗi nội bộ khi xử lý mục này',
              },
            });
          }
        }

        // 4. Compute outcome partition
        const succeededIds = results
          .filter((r) => r.status === BulkItemStatus.SUCCEEDED)
          .map((r) => r.id);
        const failedIds = results
          .filter((r) => r.status === BulkItemStatus.FAILED)
          .map((r) => r.id);

        const totalCount = uniqueIds.length;
        const successCount = succeededIds.length;
        const failureCount = failedIds.length;
        const isPartialFailure = successCount > 0 && failureCount > 0;

        let exportPayload: string | undefined = undefined;
        if (dto.action === BulkActionType.EXPORT_CSV) {
          exportPayload = buildCsvString(exportCsvHeaders, exportRows);
        }

        const batchStatus =
          failureCount === 0 ? 'COMPLETED' : successCount === 0 ? 'FAILED' : 'PARTIAL_FAILURE';

        const responseData: BulkActionResponseData = {
          batch_id: existingBatch ? existingBatch.id : batchId,
          entity_type: dto.entity_type,
          action: dto.action,
          total_count: totalCount,
          success_count: successCount,
          failure_count: failureCount,
          is_partial_failure: isPartialFailure,
          results,
          succeeded_ids: succeededIds,
          failed_ids: failedIds,
          ...(exportPayload !== undefined ? { export_payload: exportPayload } : {}),
        };

        // 5. Finalize batch record inside transaction (interruption-safe).
        //    The upfront IN_PROGRESS reservation (step 3b) or crashed batch is
        //    now updated with the actual outcome.
        if (isResumingCrashedBatch && existingBatch) {
          await tx.bulkActionBatch.update({
            where: { id: existingBatch.id, merchant_id: merchantId },
            data: {
              status: batchStatus,
              total_count: totalCount,
              success_count: successCount,
              failure_count: failureCount,
              results: responseData as any,
            },
          });
        } else if (effectiveIdempotencyKey) {
          await tx.bulkActionBatch.update({
            where: { id: batchId, merchant_id: merchantId },
            data: {
              status: batchStatus,
              total_count: totalCount,
              success_count: successCount,
              failure_count: failureCount,
              results: responseData as any,
            },
          });
        }

        return {
          data: responseData,
          meta: {
            correlation_id: correlationId,
            timestamp: new Date().toISOString(),
          },
        };
      })
      .catch((err: unknown) => {
        if (err instanceof CanonicalApiException) throw err;
        // Reservation, finalization and unrecoverable savepoint failures must not
        // reach Nest's default error logger with raw database diagnostics.
        throw new CanonicalApiException(
          HttpStatus.INTERNAL_SERVER_ERROR,
          'INTERNAL_ERROR',
          'Lỗi nội bộ khi xử lý tác vụ hàng loạt'
        );
      });
  }

  // --------------------------------------------------------------------------
  // USER ITEM EXECUTION
  // --------------------------------------------------------------------------
  private async executeUserItem(
    tx: any,
    merchantId: string,
    actor: ActorContext,
    actorStoreScopes: string[],
    actorWarehouseScopes: string[],
    actorCarrierScopes: string[],
    targetUserId: string,
    action: BulkActionType,
    params?: ValidatedBulkActionDto['params'],
    clientIp?: string,
    /** From the database, not the token: the role may have changed since sign-in. */
    actorIsOwner = false,
    correlationId?: string
  ): Promise<{ result: BulkActionItemResult; exportRow?: Record<string, unknown> }> {
    const failed = (code: string, message: string) => ({
      result: { id: targetUserId, status: BulkItemStatus.FAILED, error: { code, message } },
    });
    // 1. Fetch user scoped strictly to merchant (no cross-tenant oracle)
    const targetUser = await tx.user.findFirst({
      where: {
        id: targetUserId,
        merchant_id: merchantId,
      },
      select: {
        id: true,
        merchant_id: true,
        full_name: true,
        email: true,
        phone: true,
        role: true,
        status: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
        created_at: true,
      },
    });

    if (!targetUser) {
      return {
        result: {
          id: targetUserId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'ITEM_NOT_FOUND',
            message: 'Người dùng không tồn tại hoặc không thuộc cửa hàng của bạn',
          },
        },
      };
    }

    // Empty grants and empty target scopes deny, regardless of the actor's role.
    if (!scopesOverlap(actorStoreScopes, targetUser.store_scopes || [])) {
      return {
        result: {
          id: targetUserId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'SCOPE_FORBIDDEN',
            message: 'Bạn không có quyền quản lý người dùng ngoài phạm vi chi nhánh được phân công',
          },
        },
      };
    }
    if (!scopesOverlap(actorWarehouseScopes, targetUser.warehouse_scopes || [])) {
      return {
        result: {
          id: targetUserId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'SCOPE_FORBIDDEN',
            message: 'Bạn không có quyền quản lý người dùng ngoài phạm vi kho hàng được phân công',
          },
        },
      };
    }

    // Same rule as the single-user endpoints: only an OWNER may change an OWNER (BR-USR-05)
    if (targetUser.role === 'OWNER' && !actorIsOwner && action !== BulkActionType.EXPORT_CSV) {
      return failed(
        'FORBIDDEN',
        'Vượt quá hạn mức phân quyền: Bạn không có quyền thay đổi tài khoản của Chủ cửa hàng'
      );
    }

    // 3. Execute requested action
    switch (action) {
      case BulkActionType.ACTIVATE: {
        if (targetUser.status === 'active') {
          return {
            result: {
              id: targetUserId,
              status: BulkItemStatus.SUCCEEDED,
              data: { id: targetUserId, status: 'active', note: 'ALREADY_ACTIVE' },
            },
          };
        }

        // Only SUSPENDED -> ACTIVE, as for one user (BR-USR-04). Activation must not skip
        // email verification or reopen a deactivated account.
        if ((targetUser.status || '').toLowerCase() !== 'suspended') {
          return failed(
            'INVALID_STATUS_TRANSITION',
            'Chỉ có thể kích hoạt lại tài khoản đang ở trạng thái SUSPENDED'
          );
        }

        await tx.user.update({
          where: { id: targetUserId, merchant_id: merchantId },
          data: { status: 'active' },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'USER_ACTIVATED',
            entity_type: 'User',
            entity_id: targetUserId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({ status: targetUser.status }),
            new_value: maskAuditMetadata({
              status: 'active',
              email: maskIdentifier(targetUser.email),
              phone: maskIdentifier(targetUser.phone),
            }),
          },
        });

        return {
          result: {
            id: targetUserId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: targetUserId, status: 'active' },
          },
        };
      }

      case BulkActionType.DEACTIVATE: {
        // Invariant: Self-deactivation prohibited
        if (targetUser.id === actor.userId) {
          return {
            result: {
              id: targetUserId,
              status: BulkItemStatus.FAILED,
              error: {
                code: 'SELF_SUSPENSION_PROHIBITED',
                message: 'Bạn không thể tự vô hiệu hóa tài khoản của chính mình',
              },
            },
          };
        }

        // Only ACTIVE -> SUSPENDED, as for one user (BR-USR-04)
        if (!isActiveStatus(targetUser.status)) {
          return failed(
            'INVALID_STATUS_TRANSITION',
            'Chỉ có thể tạm dừng tài khoản đang ở trạng thái ACTIVE'
          );
        }

        // Invariant: Cannot deactivate sole active owner
        if (targetUser.role === 'OWNER') {
          const activeOwnerCount = await tx.user.count({
            where: {
              merchant_id: merchantId,
              role: 'OWNER',
              status: { in: ['active', 'ACTIVE'] },
              id: { not: targetUserId },
            },
          });

          if (activeOwnerCount === 0) {
            return {
              result: {
                id: targetUserId,
                status: BulkItemStatus.FAILED,
                error: {
                  code: 'CANNOT_REMOVE_LAST_OWNER',
                  message: 'Không thể vô hiệu hóa chủ sở hữu duy nhất còn hoạt động của cửa hàng',
                },
              },
            };
          }
        }

        await tx.user.update({
          where: { id: targetUserId, merchant_id: merchantId },
          data: { status: 'suspended' },
        });

        // Revoke, not delete, so each session keeps who revoked it and why (BR-SESS)
        await this.sessionService.revokeTargetUserSessions(
          targetUserId,
          merchantId,
          actor.userId,
          'BULK_DEACTIVATION',
          correlationId || '',
          clientIp,
          tx
        );

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'USER_SUSPENDED',
            entity_type: 'User',
            entity_id: targetUserId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({ status: targetUser.status }),
            new_value: maskAuditMetadata({
              status: 'suspended',
              reason: params?.reason || 'Bulk deactivation',
              email: maskIdentifier(targetUser.email),
              phone: maskIdentifier(targetUser.phone),
            }),
          },
        });

        return {
          result: {
            id: targetUserId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: targetUserId, status: 'suspended' },
          },
        };
      }

      case BulkActionType.ASSIGN_SCOPES: {
        const targetStoreScopes = params?.store_scopes;
        const targetWarehouseScopes = params?.warehouse_scopes;
        const targetCarrierScopes = params?.carrier_account_scopes;

        // Enforce privilege ceiling
        if (!actorIsOwner) {
          if (targetStoreScopes && targetStoreScopes.length > 0) {
            const actorStores = new Set(actorStoreScopes || []);
            if (!actorStores.has('*')) {
              const unheldStores = targetStoreScopes.filter((s) => !actorStores.has(s));
              if (unheldStores.length > 0) {
                return {
                  result: {
                    id: targetUserId,
                    status: BulkItemStatus.FAILED,
                    error: {
                      code: 'PRIVILEGE_CEILING_EXCEEDED',
                      message: `Vượt quá hạn mức phân quyền: Chi nhánh không thuộc phạm vi quản lý (${unheldStores.join(', ')})`,
                    },
                  },
                };
              }
            }
          }

          if (targetWarehouseScopes && targetWarehouseScopes.length > 0) {
            const actorWarehouses = new Set(actorWarehouseScopes || []);
            if (!actorWarehouses.has('*')) {
              const unheldWarehouses = targetWarehouseScopes.filter((w) => !actorWarehouses.has(w));
              if (unheldWarehouses.length > 0) {
                return {
                  result: {
                    id: targetUserId,
                    status: BulkItemStatus.FAILED,
                    error: {
                      code: 'PRIVILEGE_CEILING_EXCEEDED',
                      message: `Vượt quá hạn mức phân quyền: Kho hàng không thuộc phạm vi quản lý (${unheldWarehouses.join(', ')})`,
                    },
                  },
                };
              }
            }
          }

          if (targetCarrierScopes && targetCarrierScopes.length > 0) {
            const actorCarriers = new Set(actorCarrierScopes || []);
            if (!actorCarriers.has('*')) {
              const unheldCarriers = targetCarrierScopes.filter((c) => !actorCarriers.has(c));
              if (unheldCarriers.length > 0) {
                return {
                  result: {
                    id: targetUserId,
                    status: BulkItemStatus.FAILED,
                    error: {
                      code: 'PRIVILEGE_CEILING_EXCEEDED',
                      message: `Vượt quá hạn mức phân quyền: Tài khoản vận chuyển không thuộc phạm vi quản lý (${unheldCarriers.join(', ')})`,
                    },
                  },
                };
              }
            }
          }
        }

        const newStoreScopes =
          targetStoreScopes !== undefined
            ? Array.from(new Set(targetStoreScopes))
            : targetUser.store_scopes;
        const newWarehouseScopes =
          targetWarehouseScopes !== undefined
            ? Array.from(new Set(targetWarehouseScopes))
            : targetUser.warehouse_scopes;
        const newCarrierScopes =
          targetCarrierScopes !== undefined
            ? Array.from(new Set(targetCarrierScopes))
            : targetUser.carrier_account_scopes;

        await tx.user.update({
          where: { id: targetUserId, merchant_id: merchantId },
          data: {
            store_scopes: newStoreScopes,
            warehouse_scopes: newWarehouseScopes,
            carrier_account_scopes: newCarrierScopes,
          },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'USER_SCOPE_UPDATED',
            entity_type: 'User',
            entity_id: targetUserId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({
              store_scopes: targetUser.store_scopes,
              warehouse_scopes: targetUser.warehouse_scopes,
              carrier_account_scopes: targetUser.carrier_account_scopes,
            }),
            new_value: maskAuditMetadata({
              store_scopes: newStoreScopes,
              warehouse_scopes: newWarehouseScopes,
              carrier_account_scopes: newCarrierScopes,
              email: maskIdentifier(targetUser.email),
            }),
          },
        });

        return {
          result: {
            id: targetUserId,
            status: BulkItemStatus.SUCCEEDED,
            data: {
              id: targetUserId,
              store_scopes: newStoreScopes,
              warehouse_scopes: newWarehouseScopes,
              carrier_account_scopes: newCarrierScopes,
            },
          },
        };
      }

      case BulkActionType.EXPORT_CSV: {
        return {
          result: {
            id: targetUserId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: targetUserId, full_name: targetUser.full_name },
          },
          exportRow: {
            id: targetUser.id,
            full_name: targetUser.full_name,
            email: maskIdentifier(targetUser.email),
            phone: maskIdentifier(targetUser.phone),
            role: targetUser.role,
            status: targetUser.status,
            store_scopes: (targetUser.store_scopes || []).join(';'),
            warehouse_scopes: (targetUser.warehouse_scopes || []).join(';'),
            created_at: targetUser.created_at.toISOString(),
          },
        };
      }

      default:
        return {
          result: {
            id: targetUserId,
            status: BulkItemStatus.FAILED,
            error: {
              code: 'UNSUPPORTED_BULK_ACTION',
              message: `Hành động '${action}' không được hỗ trợ cho người dùng`,
            },
          },
        };
    }
  }

  // --------------------------------------------------------------------------
  // BRANCH ITEM EXECUTION
  // --------------------------------------------------------------------------
  private async executeBranchItem(
    tx: any,
    merchantId: string,
    actor: ActorContext,
    actorStoreScopes: string[],
    branchId: string,
    action: BulkActionType,
    clientIp?: string
  ): Promise<{ result: BulkActionItemResult; exportRow?: Record<string, unknown> }> {
    const branch = await tx.branch.findFirst({
      where: {
        id: branchId,
        merchant_id: merchantId,
      },
    });

    if (!branch) {
      return {
        result: {
          id: branchId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'ITEM_NOT_FOUND',
            message: 'Chi nhánh không tồn tại hoặc không thuộc cửa hàng của bạn',
          },
        },
      };
    }

    // FEAT-RBAC-02 Scope check for branch
    if (
      !actorStoreScopes.includes('*') &&
      !actorStoreScopes.includes(branch.id) &&
      !actorStoreScopes.includes(branch.code)
    ) {
      return {
        result: {
          id: branchId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'SCOPE_FORBIDDEN',
            message: 'Bạn không có quyền quản trị chi nhánh này',
          },
        },
      };
    }

    switch (action) {
      case BulkActionType.ACTIVATE: {
        if (branch.status === 'ACTIVE') {
          return {
            result: {
              id: branchId,
              status: BulkItemStatus.SUCCEEDED,
              data: { id: branchId, status: 'ACTIVE', note: 'ALREADY_ACTIVE' },
            },
          };
        }

        await tx.branch.update({
          where: { id: branchId, merchant_id: merchantId },
          data: { status: 'ACTIVE' },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'BRANCH_ACTIVATED',
            entity_type: 'Branch',
            entity_id: branchId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({ status: branch.status }),
            new_value: maskAuditMetadata({
              status: 'ACTIVE',
              name: branch.name,
              code: branch.code,
            }),
          },
        });

        return {
          result: {
            id: branchId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: branchId, status: 'ACTIVE' },
          },
        };
      }

      case BulkActionType.DEACTIVATE: {
        const freshBranch =
          (await tx.branch.findFirst?.({
            where: { id: branchId, merchant_id: merchantId },
          })) || branch;
        if (freshBranch.is_default) {
          return {
            result: {
              id: branchId,
              status: BulkItemStatus.FAILED,
              error: {
                code: 'CANNOT_DEACTIVATE_DEFAULT_BRANCH',
                message: 'Không thể vô hiệu hóa chi nhánh mặc định',
              },
            },
          };
        }

        await tx.branch.update({
          where: { id: branchId, merchant_id: merchantId },
          data: { status: 'INACTIVE' },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'BRANCH_DEACTIVATED',
            entity_type: 'Branch',
            entity_id: branchId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({ status: branch.status }),
            new_value: maskAuditMetadata({
              status: 'INACTIVE',
              name: branch.name,
              code: branch.code,
            }),
          },
        });

        return {
          result: {
            id: branchId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: branchId, status: 'INACTIVE' },
          },
        };
      }

      case BulkActionType.EXPORT_CSV: {
        return {
          result: {
            id: branchId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: branchId, name: branch.name, code: branch.code },
          },
          exportRow: {
            id: branch.id,
            name: branch.name,
            code: branch.code,
            phone: maskIdentifier(branch.phone),
            address: branch.address || '',
            is_default: branch.is_default ? 'true' : 'false',
            status: branch.status,
            created_at: branch.created_at.toISOString(),
          },
        };
      }

      default:
        return {
          result: {
            id: branchId,
            status: BulkItemStatus.FAILED,
            error: {
              code: 'UNSUPPORTED_BULK_ACTION',
              message: `Hành động '${action}' không được hỗ trợ cho chi nhánh`,
            },
          },
        };
    }
  }

  // --------------------------------------------------------------------------
  // WAREHOUSE ITEM EXECUTION
  // --------------------------------------------------------------------------
  private async executeWarehouseItem(
    tx: any,
    merchantId: string,
    actor: ActorContext,
    actorWarehouseScopes: string[],
    warehouseId: string,
    action: BulkActionType,
    clientIp?: string
  ): Promise<{ result: BulkActionItemResult; exportRow?: Record<string, unknown> }> {
    const warehouse = await tx.warehouse.findFirst({
      where: {
        id: warehouseId,
        merchant_id: merchantId,
      },
    });

    if (!warehouse) {
      return {
        result: {
          id: warehouseId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'ITEM_NOT_FOUND',
            message: 'Kho hàng không tồn tại hoặc không thuộc cửa hàng của bạn',
          },
        },
      };
    }

    // FEAT-RBAC-02 Scope check for warehouse
    if (
      !actorWarehouseScopes.includes('*') &&
      !actorWarehouseScopes.includes(warehouse.id) &&
      !actorWarehouseScopes.includes(warehouse.code)
    ) {
      return {
        result: {
          id: warehouseId,
          status: BulkItemStatus.FAILED,
          error: {
            code: 'SCOPE_FORBIDDEN',
            message: 'Bạn không có quyền quản trị kho hàng này',
          },
        },
      };
    }

    switch (action) {
      case BulkActionType.ACTIVATE: {
        if (warehouse.status === 'active') {
          return {
            result: {
              id: warehouseId,
              status: BulkItemStatus.SUCCEEDED,
              data: { id: warehouseId, status: 'active', note: 'ALREADY_ACTIVE' },
            },
          };
        }

        await tx.warehouse.update({
          where: { id: warehouseId, merchant_id: merchantId },
          data: { status: 'active' },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'WAREHOUSE_ACTIVATED',
            entity_type: 'Warehouse',
            entity_id: warehouseId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({ status: warehouse.status }),
            new_value: maskAuditMetadata({
              status: 'active',
              name: warehouse.name,
              code: warehouse.code,
            }),
          },
        });

        return {
          result: {
            id: warehouseId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: warehouseId, status: 'active' },
          },
        };
      }

      case BulkActionType.DEACTIVATE: {
        const freshWh =
          (await tx.warehouse.findFirst?.({
            where: { id: warehouseId, merchant_id: merchantId },
          })) || warehouse;
        if (freshWh.is_default) {
          return {
            result: {
              id: warehouseId,
              status: BulkItemStatus.FAILED,
              error: {
                code: 'CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE',
                message: 'Không thể vô hiệu hóa kho hàng mặc định',
              },
            },
          };
        }

        await tx.warehouse.update({
          where: { id: warehouseId, merchant_id: merchantId },
          data: { status: 'inactive' },
        });

        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: actor.userId,
            action: 'WAREHOUSE_DEACTIVATED',
            entity_type: 'Warehouse',
            entity_id: warehouseId,
            ip_address: clientIp || '127.0.0.1',
            old_value: maskAuditMetadata({ status: warehouse.status }),
            new_value: maskAuditMetadata({
              status: 'inactive',
              name: warehouse.name,
              code: warehouse.code,
            }),
          },
        });

        return {
          result: {
            id: warehouseId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: warehouseId, status: 'inactive' },
          },
        };
      }

      case BulkActionType.EXPORT_CSV: {
        return {
          result: {
            id: warehouseId,
            status: BulkItemStatus.SUCCEEDED,
            data: { id: warehouseId, name: warehouse.name, code: warehouse.code },
          },
          exportRow: {
            id: warehouse.id,
            name: warehouse.name,
            code: warehouse.code,
            status: warehouse.status,
            is_default: warehouse.is_default ? 'true' : 'false',
            contact_name: warehouse.contact_name,
            contact_phone: maskIdentifier(warehouse.contact_phone),
            contact_email: maskIdentifier(warehouse.contact_email),
            address_line: warehouse.address_line,
            city: warehouse.city,
            created_at: warehouse.created_at.toISOString(),
          },
        };
      }

      default:
        return {
          result: {
            id: warehouseId,
            status: BulkItemStatus.FAILED,
            error: {
              code: 'UNSUPPORTED_BULK_ACTION',
              message: `Hành động '${action}' không được hỗ trợ cho kho hàng`,
            },
          },
        };
    }
  }
}
