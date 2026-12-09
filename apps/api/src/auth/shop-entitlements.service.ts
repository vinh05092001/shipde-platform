import { Injectable, Inject } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ShopEntitlementCommand } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from './auth.service';
import {
  expectedVersion,
  invalid,
  reasonAndNote,
  withAdminShop,
  type Operator,
  type ShopIdentity,
} from './admin-shop-tx';
import {
  capability,
  effectiveAccess,
  effectiveCapabilities,
  isCapability,
  type Capability,
  type CapabilityState,
} from './shop-entitlement';

export type { Operator } from './admin-shop-tx';
// BIL-03 SePay matching imports the admin session check from here.
export { liveOperator } from './admin-shop-tx';

/** D4: an override may last at most a year; open-ended overrides pass `effective_until: null`. */
const MAX_OVERRIDE_MS = 366 * 24 * 60 * 60 * 1000;

function legacyCommand(raw: unknown): ShopEntitlementCommand {
  const body = raw as Partial<ShopEntitlementCommand> | null;
  if (
    !body ||
    typeof body.enabled !== 'boolean' ||
    !Number.isInteger(body.expected_version) ||
    body.expected_version! < 0 ||
    body.expected_version! > 2147483647 ||
    !['SHOP_REQUEST', 'PLATFORM_REVIEW'].includes(body.reason ?? '') ||
    Object.keys(body).length !== 3
  )
    throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Kiểm tra lý do và phiên bản quyền');
  return body as ShopEntitlementCommand;
}

const ALLOWED_KEYS = new Set(['enabled', 'expected_version', 'reason', 'note', 'effective_until']);

/** FEAT-ADM-06: `{ enabled, expected_version, reason, note, effective_until? }`. */
export function capabilityCommand(raw: unknown, now: Date) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Thiếu nội dung');
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((k) => !ALLOWED_KEYS.has(k))) throw invalid('Trường không hợp lệ');
  if (typeof body.enabled !== 'boolean') throw invalid('Chọn bật hoặc tắt');
  const expected_version = expectedVersion(body.expected_version);
  const { reason, note } = reasonAndNote(body);
  let effective_until: Date | null = null;
  if (body.effective_until !== undefined && body.effective_until !== null) {
    const parsed =
      typeof body.effective_until === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(
        body.effective_until
      )
        ? new Date(body.effective_until)
        : null;
    if (!parsed || Number.isNaN(parsed.getTime())) throw invalid('Thời hạn không hợp lệ');
    if (parsed.getTime() <= now.getTime()) throw invalid('Thời hạn phải ở tương lai');
    if (parsed.getTime() - now.getTime() > MAX_OVERRIDE_MS)
      throw invalid('Thời hạn tối đa là một năm');
    effective_until = parsed;
  }
  return { enabled: body.enabled, expected_version, reason, note, effective_until };
}

const conflict = () =>
  new CanonicalApiException(409, 'VERSION_CONFLICT', 'Quyền đã đổi. Tải lại quyền.');

const legacyView = (s: CapabilityState) => ({
  capability_id: s.capability_id,
  enabled: s.enabled,
  source: s.source,
  version: s.version,
});

@Injectable()
export class ShopEntitlementsService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** FEAT-ADM-04 alias: CARRIER_PERFORMANCE_READ with the original command and response. */
  execute(id: string, actor: Operator, correlation_id: string, write?: { raw: unknown }) {
    return withAdminShop(this.db, id, actor, Boolean(write), async (tx, identity) => {
      const before = legacyView(await effectiveAccess(tx, identity.merchant_id));
      if (!write) return { ...identity, ...before };
      const { enabled, expected_version, reason } = legacyCommand(write.raw);
      if (before.version !== expected_version) throw conflict();
      if (before.enabled === enabled) return { ...identity, ...before };
      const after = {
        capability_id: capability,
        enabled,
        source: 'explicit' as const,
        version: before.version + 1,
      };
      await this.store(tx, identity, capability, enabled, after.version, null);
      await tx.auditLog.create({
        data: {
          merchant_id: null,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'shop.entitlement_changed',
          entity_type: 'shop_entitlement',
          entity_id: identity.merchant_id,
          old_value: before,
          new_value: { ...after, correlation_id },
          reason,
        },
      });
      return { ...identity, ...after };
    });
  }

  /** FEAT-ADM-06: every catalog capability with its default, override and expiry. */
  list(id: string, actor: Operator) {
    return withAdminShop(this.db, id, actor, false, async (tx, identity) => ({
      ...identity,
      capabilities: await effectiveCapabilities(tx, identity.merchant_id),
    }));
  }

  /** FEAT-ADM-06: set one capability override, optionally until `effective_until` (D4). */
  set(id: string, capabilityId: string, actor: Operator, correlation_id: string, raw: unknown) {
    if (!isCapability(capabilityId))
      return Promise.reject(
        new CanonicalApiException(404, 'NOT_FOUND', 'Không có quyền dùng này trong danh mục')
      );
    return withAdminShop(this.db, id, actor, true, async (tx, identity) => {
      const now = new Date();
      const before = await effectiveAccess(tx, identity.merchant_id, capabilityId, now);
      const command = capabilityCommand(raw, now);
      if (before.version !== command.expected_version) throw conflict();
      const until = command.effective_until?.toISOString() ?? null;
      // Replaying the override already in force changes nothing and writes no audit.
      if (
        before.source === 'explicit' &&
        before.override?.enabled === command.enabled &&
        before.override.effective_until === until
      )
        return { ...identity, capability: before };
      const version = before.version + 1;
      await this.store(
        tx,
        identity,
        capabilityId,
        command.enabled,
        version,
        command.effective_until
      );
      const after: CapabilityState = {
        capability_id: capabilityId,
        enabled: command.enabled,
        default_enabled: before.default_enabled,
        source: 'explicit',
        version,
        override: { enabled: command.enabled, effective_until: until, lapsed: false },
      };
      await tx.auditLog.create({
        data: {
          merchant_id: null,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'shop.entitlement_changed',
          entity_type: 'shop_entitlement',
          entity_id: identity.merchant_id,
          old_value: before as unknown as Prisma.InputJsonObject,
          new_value: { ...after, note: command.note, correlation_id } as Prisma.InputJsonObject,
          reason: command.reason,
        },
      });
      return { ...identity, capability: after };
    });
  }

  private async store(
    tx: Prisma.TransactionClient,
    identity: ShopIdentity,
    capability_id: Capability,
    enabled: boolean,
    version: number,
    effective_until: Date | null
  ) {
    const key = { merchant_id: identity.merchant_id, capability_id };
    await tx.shopEntitlement.upsert({
      where: { merchant_id_capability_id: key },
      create: { ...key, enabled, version, effective_until },
      update: { enabled, version, effective_until, updated_at: new Date() },
    });
  }
}
