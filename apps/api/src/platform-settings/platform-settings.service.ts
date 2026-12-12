import { Inject, Injectable } from '@nestjs/common';
import type { PlatformSetting, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { assertOperator, type Operator } from '../admin-security/admin-security.service';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import {
  isFlag,
  keys,
  type CarrierSetting,
  type Key,
  command,
  suffix,
} from './platform-setting-values';
import { PlatformSettingsProbe } from './platform-settings-probe';
import { PlatformSettingsRuntime } from './platform-settings-runtime';

const conflict = () =>
  new CanonicalApiException(
    409,
    'CONFLICT',
    'Cấu hình đã thay đổi. Hãy tải lại trước khi chỉnh sửa.'
  );
const unavailable = () =>
  new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa thể xử lý cài đặt nền tảng.', true);

@Injectable()
export class PlatformSettingsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CarrierVault) private readonly vault: CarrierVault,
    @Inject(PlatformSettingsRuntime) private readonly runtime: PlatformSettingsRuntime,
    @Inject(PlatformSettingsProbe) private readonly probe: PlatformSettingsProbe
  ) {}

  private run<T>(actor: Operator, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.db
      .$transaction(async (tx) => {
        await assertOperator(tx, actor);
        return work(tx);
      })
      .catch((err: unknown) => {
        if (err instanceof CanonicalApiException) throw err;
        throw unavailable();
      });
  }

  private summary(key: Key, row: PlatformSetting | null) {
    const revision = row?.revision ?? null;
    if (isFlag(key))
      return {
        key,
        revision,
        enabled: this.runtime.resolveFlag(key, row),
        source: row ? 'PLATFORM' : 'DEFAULT',
      };
    try {
      const value = this.runtime.resolve(key, row);
      return {
        key,
        revision,
        source: row ? (value ? 'PLATFORM' : 'CLEARED') : value ? 'ENV' : 'UNSET',
        primary_suffix: suffix(value?.primary),
        secondary_suffix: suffix(value?.secondary),
      };
    } catch {
      return { key, revision, source: 'UNAVAILABLE', primary_suffix: null, secondary_suffix: null };
    }
  }

  list(actor: Operator) {
    return this.run(actor, async (tx) => {
      const rows = await tx.platformSetting.findMany();
      return keys.map((key) => this.summary(key, rows.find((row) => row.key === key) ?? null));
    });
  }

  async save(actor: Operator, key: Key, body: unknown, correlationId: string) {
    const summary = await this.run(actor, async (tx) => {
      const { revision, value } = command(key, body);
      const current = await tx.platformSetting.findUnique({ where: { key } });
      if ((current?.revision ?? null) !== revision) throw conflict();
      const next = {
        key,
        revision: randomUUID(),
        enabled: typeof value === 'boolean' ? value : null,
        ciphertext: value && typeof value === 'object' ? '' : null,
      };
      if (value && typeof value === 'object') {
        next.ciphertext = this.vault.sealPlatform(key, next.revision, JSON.stringify(value));
      }
      // CAS both the first insert and rotations. Audit and switch commit together.
      const written =
        revision === null
          ? await tx.platformSetting.createMany({ data: [next], skipDuplicates: true })
          : await tx.platformSetting.updateMany({ where: { key, revision }, data: next });
      if (written.count !== 1) throw conflict();
      await tx.auditLog.create({
        data: {
          merchant_id: null,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'platform.settings.changed',
          entity_type: 'platform_setting',
          entity_id: key,
          old_value: { revision, enabled: current?.enabled ?? null },
          new_value: {
            revision: next.revision,
            enabled: next.enabled,
            correlation_id: correlationId,
            operation: value === null ? 'CLEAR' : typeof value === 'boolean' ? 'FLAG' : 'REPLACE',
          },
        },
      });
      return this.summary(key, next);
    });
    await this.runtime.refreshJtCapability();
    return summary;
  }

  async check(actor: Operator, key: CarrierSetting) {
    const snapshot = await this.run(actor, async (tx) => {
      const row = await tx.platformSetting.findUnique({ where: { key } });
      return { value: this.runtime.resolve(key, row), revision: row?.revision ?? null };
    });
    const result = snapshot.value
      ? await this.probe.check(key, snapshot.value).catch(() => 'UNAVAILABLE' as const)
      : 'UNSET';
    // No transaction held during network I/O; do not report an old credential as verified.
    return this.run(actor, async (tx) => {
      const current = await tx.platformSetting.findUnique({ where: { key } });
      if ((current?.revision ?? null) !== snapshot.revision) throw conflict();
      return { result };
    });
  }
}
