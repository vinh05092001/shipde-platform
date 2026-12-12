import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PlatformSetting } from '@prisma/client';
import { ghnPartner, jtOrigin, JT_PRODUCTION } from '@shipde/config';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import {
  type CarrierSetting,
  type Flag,
  type Key,
  type Value,
  secret,
} from './platform-setting-values';

export function fallback(key: Key, env = process.env): Value | null {
  if (key === 'google_maps_browser')
    return env.GOOGLE_MAPS_BROWSER_KEY ? { primary: env.GOOGLE_MAPS_BROWSER_KEY } : null;
  const production = key.endsWith('_production');
  if (key.startsWith('ghn_')) {
    const partner = ghnPartner(env, production ? 'production' : 'sandbox');
    return partner && { primary: partner.token, secondary: partner.shopId };
  }
  if (key.startsWith('jt_')) {
    const origin = jtOrigin(env.JT_API_BASE_URL);
    // Legacy global J&T credentials belong only to the legacy origin. Never cross environments.
    const { JT_PRIVATE_KEY: primary, JT_API_ACCOUNT: secondary } = env;
    return origin &&
      production === (origin === JT_PRODUCTION) &&
      primary?.trim() &&
      secondary?.trim()
      ? { primary, secondary }
      : null;
  }
  return null;
}

const flagEnv: Record<Flag, string> = {
  ghn_station_lookup: 'GHN_STATION_LOOKUP',
  ghn_otp_linking: 'GHN_OTP_LINKING',
  maps_embed: 'MAPS_EMBED',
};

@Injectable()
export class PlatformSettingsRuntime implements OnModuleDestroy {
  private checkJt?: () => Promise<boolean>;
  private jtAvailable = false;
  private jtRefresh = Promise.resolve();
  private jtTimer?: NodeJS.Timeout;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CarrierVault) private readonly vault: CarrierVault
  ) {}

  get jtConfigured() {
    return this.jtAvailable;
  }

  watchJtCapability(check: () => Promise<boolean>) {
    this.checkJt = check;
    this.jtTimer = setInterval(() => void this.refreshJtCapability(), 60_000);
    this.jtTimer.unref();
    return this.refreshJtCapability();
  }

  refreshJtCapability() {
    const check = this.checkJt;
    if (check) {
      // Serialize polls and post-commit reads so an older result cannot undo a newer save.
      this.jtRefresh = this.jtRefresh.then(async () => {
        let timer: NodeJS.Timeout | undefined;
        try {
          this.jtAvailable = await Promise.race([
            check(),
            new Promise<boolean>((resolve) => {
              timer = setTimeout(() => resolve(false), 7000);
              timer.unref();
            }),
          ]);
        } catch {
          this.jtAvailable = false;
        } finally {
          clearTimeout(timer);
        }
      });
    }
    return this.jtRefresh;
  }

  onModuleDestroy() {
    clearInterval(this.jtTimer);
  }

  /** Only absence falls back. Explicit clear, an unreadable override and read failures do not. */
  resolve(key: Key, row: PlatformSetting | null): Value | null {
    if (!row) return fallback(key);
    if (!row.ciphertext) return null;
    return secret(key, JSON.parse(this.vault.openPlatform(key, row.revision, row.ciphertext)));
  }

  resolveFlag(key: Flag, row: PlatformSetting | null) {
    return row?.enabled ?? process.env[flagEnv[key]] === 'true';
  }

  async carrier(
    key: CarrierSetting,
    envFallback: Value | null = fallback(key),
    db: Pick<PrismaService, 'platformSetting'> = this.db
  ) {
    const row = await db.platformSetting.findUnique({ where: { key } });
    return row ? this.resolve(key, row) : envFallback;
  }

  async ghnPartner(environment: string, db: Pick<PrismaService, 'platformSetting'> = this.db) {
    if (environment !== 'sandbox' && environment !== 'production') return null;
    const key = environment === 'sandbox' ? 'ghn_sandbox' : 'ghn_production';
    const value = await this.carrier(key, undefined, db);
    return value?.secondary ? { token: value.primary, shopId: value.secondary } : null;
  }

  async flag(key: Flag, db: Pick<PrismaService, 'platformSetting'> = this.db) {
    return this.resolveFlag(key, await db.platformSetting.findUnique({ where: { key } }));
  }

  async maps() {
    const rows = await this.db.platformSetting.findMany({
      where: { key: { in: ['maps_embed', 'google_maps_browser'] } },
    });
    if (!this.resolveFlag('maps_embed', rows.find((row) => row.key === 'maps_embed') ?? null))
      return null;
    return this.resolve(
      'google_maps_browser',
      rows.find((row) => row.key === 'google_maps_browser') ?? null
    );
  }
}
