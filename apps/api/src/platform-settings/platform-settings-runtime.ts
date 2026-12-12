import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PlatformSetting } from '@prisma/client';
import { ghnPartner, ghnPartnerSettings, jtOrigin, JT_PRODUCTION } from '@shipde/config';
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
  const tag = production ? 'PRODUCTION' : 'SANDBOX';
  if (key.startsWith('ghn_')) {
    // Same names and legacy STAGING aliases as the API config (packages/config ghn.ts).
    const partner = ghnPartner(ghnPartnerSettings(env), production ? 'production' : 'sandbox');
    return partner ? { primary: partner.token, secondary: partner.shopId } : null;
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

  async carrier(key: CarrierSetting, envFallback: Value | null = fallback(key)) {
    const row = await this.db.platformSetting.findUnique({ where: { key } });
    return row ? this.resolve(key, row) : envFallback;
  }

  async flag(key: Flag) {
    return this.resolveFlag(key, await this.db.platformSetting.findUnique({ where: { key } }));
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
