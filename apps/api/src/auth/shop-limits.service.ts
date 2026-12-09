import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from './auth.service';
import {
  expectedVersion,
  invalid,
  reasonAndNote,
  withAdminShop,
  type Operator,
} from './admin-shop-tx';
import { LIMIT_KEYS, readLimits, shopUsage, type ShopLimits } from './shop-limits';

const MAX_LIMIT = 100000;
const ALLOWED_KEYS = new Set(['expected_version', 'reason', 'note', 'limits']);

/** `{ expected_version, reason, note, limits: { <each key>: integer >= 0 | null } }`. */
export function limitsCommand(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Thiếu nội dung');
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((k) => !ALLOWED_KEYS.has(k))) throw invalid('Trường không hợp lệ');
  const expected_version = expectedVersion(body.expected_version);
  const { reason, note } = reasonAndNote(body);
  const given = body.limits as Record<string, unknown> | null | undefined;
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw invalid('Thiếu hạn mức');
  const keys = Object.keys(given);
  if (keys.length !== LIMIT_KEYS.length || keys.some((k) => !LIMIT_KEYS.includes(k as never)))
    throw invalid('Cần đủ bốn hạn mức');
  const limits = {} as ShopLimits;
  for (const key of LIMIT_KEYS) {
    const value = given[key];
    if (
      value !== null &&
      (!Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX_LIMIT)
    )
      throw invalid('Hạn mức là số nguyên từ 0 đến 100000, hoặc để trống là không giới hạn');
    limits[key] = value as number | null;
  }
  return { expected_version, reason, note, limits };
}

/** FEAT-ADM-06 D5: read and set a shop's resource limits with usage, version, reason and audit. */
@Injectable()
export class ShopLimitsService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  get(id: string, actor: Operator) {
    return withAdminShop(this.db, id, actor, false, async (tx, identity) => {
      const { version, limits } = await readLimits(tx, identity.merchant_id);
      return { ...identity, version, limits, usage: await shopUsage(tx, identity.merchant_id) };
    });
  }

  set(id: string, actor: Operator, correlation_id: string, raw: unknown) {
    return withAdminShop(this.db, id, actor, true, async (tx, identity) => {
      const before = await readLimits(tx, identity.merchant_id);
      const command = limitsCommand(raw);
      if (before.version !== command.expected_version)
        throw new CanonicalApiException(409, 'VERSION_CONFLICT', 'Hạn mức đã đổi. Tải lại.');
      const usage = await shopUsage(tx, identity.merchant_id);
      if (LIMIT_KEYS.every((k) => before.limits[k] === command.limits[k]))
        return { ...identity, ...before, usage };
      const version = before.version + 1;
      // A repeatable-read addition may have started before this first limit row existed.
      // Version the already-locked merchant tuple so that waiter's key-share lock detects the change.
      if (before.version === 0)
        await tx.$executeRaw`UPDATE merchants SET updated_at = updated_at WHERE id = ${identity.merchant_id}::uuid`;
      await tx.shopLimit.upsert({
        where: { merchant_id: identity.merchant_id },
        create: { merchant_id: identity.merchant_id, ...command.limits, version },
        update: { ...command.limits, version, updated_at: new Date() },
      });
      await tx.auditLog.create({
        data: {
          merchant_id: null,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'shop.limits_changed',
          entity_type: 'shop_limits',
          entity_id: identity.merchant_id,
          old_value: before as unknown as Prisma.InputJsonObject,
          // Usage is recorded so a limit set below current use is visible in the history (D5).
          new_value: {
            version,
            limits: command.limits,
            usage,
            note: command.note,
            correlation_id,
          } as unknown as Prisma.InputJsonObject,
          reason: command.reason,
        },
      });
      return { ...identity, version, limits: command.limits, usage };
    });
  }
}
