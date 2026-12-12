import { jtOrigin, JT_PRODUCTION, type AppConfig } from '@shipde/config';
import { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import { APP_CONFIG } from '../config.token';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { JtClient } from '../jt/jt-client';
import { openJtShop } from '../jt/jt-credentials';
import { PrismaService } from '../prisma/prisma.service';
import { GhnClient } from './ghn-client';
import { accountCredentials } from './ghn-credentials';

export const partnerClientProviders = [
  {
    provide: GhnClient,
    inject: [APP_CONFIG, PrismaService, CarrierVault, CapabilityRegistry, PlatformSettingsRuntime],
    useFactory: (
      config: AppConfig,
      db: PrismaService,
      vault: CarrierVault,
      registry: CapabilityRegistry,
      settings: PlatformSettingsRuntime
    ) =>
      config.CARRIER_MODE === 'live'
        ? new GhnClient(
            config.GHN_API_BASE_URL,
            accountCredentials(db, vault, registry, 'GHN', settings)
          )
        : null,
  },
  {
    provide: JtClient,
    inject: [APP_CONFIG, PrismaService, CarrierVault, CapabilityRegistry, PlatformSettingsRuntime],
    useFactory: async (
      config: AppConfig,
      db: PrismaService,
      vault: CarrierVault,
      registry: CapabilityRegistry,
      settings: PlatformSettingsRuntime
    ) => {
      if (config.CARRIER_MODE !== 'live') return null;
      const { JT_PRIVATE_KEY: primary, JT_API_ACCOUNT: secondary } = config;
      const envAuth = primary?.trim() && secondary?.trim() ? { primary, secondary } : null;
      const load = async (environment: string) => {
        const value = await settings.carrier(
          environment === 'production' ? 'jt_production' : 'jt_sandbox',
          envAuth
        );
        return value?.secondary ? { key: value.primary, apiAccount: value.secondary } : null;
      };
      const origin = jtOrigin(config.JT_API_BASE_URL);
      const atBoot = origin
        ? await load(origin === JT_PRODUCTION ? 'production' : 'sandbox').catch(() => null)
        : null;
      return new JtClient(
        config,
        openJtShop(db, vault, registry),
        undefined,
        undefined,
        load,
        envAuth !== null || atBoot !== null
      );
    },
  },
];
