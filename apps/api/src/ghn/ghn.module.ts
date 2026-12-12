import { Module } from '@nestjs/common';
import { jtOrigin, JT_PRODUCTION, validateConfig, type AppConfig } from '@shipde/config';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import { APP_CONFIG } from '../config.token';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CARRIER_PROBE, GhnProbe, type CarrierProbes } from '../carrier-accounts/carrier-probe';
import { GhtkClient } from '../ghtk/ghtk-client';
import { JtClient, unconfigured } from '../jt/jt-client';
import { openJtShop } from '../jt/jt-credentials';
import { JtGateways } from '../jt/jt-gateways';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import {
  CARRIER_CREATE_GATEWAY,
  type CarrierCreateGateway,
  UnconfirmedCarrierGateway,
} from '../shipment-create/carrier-create-gateway';
import {
  CARRIER_CANCEL_GATEWAY,
  type CarrierCancelGateway,
  UnconfirmedCancelGateway,
} from '../shipment-cancel/cancel-gateway';
import {
  CARRIER_UPDATE_GATEWAY,
  type CarrierUpdateGateway,
  UnconfirmedCarrierUpdateGateway,
} from '../shipment-update/carrier-update-gateway';
import { CARRIER_LABEL_GATEWAY } from '../labels/label-carrier-gateway';
import {
  CARRIER_LABEL_DOCUMENT_ACTIVE,
  carrierLabelGateway,
  ghtkLive,
} from './carrier-label-dispatch';
import { GhnClient } from './ghn-client';
import { accountCredentials } from './ghn-credentials';
import { GhnCreateGateway, GhnCancelGateway, GhnUpdateGateway } from './ghn-gateways';

import { ViettelPostClient, isViettelPost } from '../viettel-post/viettel-client';
import { ViettelStatus } from '../viettel-post/viettel-status';

export {
  CARRIER_LABEL_DOCUMENT_ACTIVE,
  carrierLabelGateway,
  ghnLabelGateway,
} from './carrier-label-dispatch';

type ViettelPost = { client: ViettelPostClient; status: ViettelStatus };

function binding<T>(
  provide: symbol,
  live: (ghn: GhnClient, jt: JtGateways, vtp: ViettelPost, ghtk: GhtkClient) => T,
  Disabled: new () => T
) {
  return {
    provide,
    inject: [GhnClient, JtClient, ViettelPostClient, ViettelStatus, GhtkClient],
    useFactory: (
      ghn: GhnClient | null,
      jt: JtClient | null,
      vtp: ViettelPostClient | null,
      status: ViettelStatus | null,
      ghtk: GhtkClient | null
    ) =>
      ghn && jt && vtp && status && ghtk
        ? live(ghn, new JtGateways(jt), { client: vtp, status }, ghtk)
        : new Disabled(),
  };
}

@Module({
  imports: [PrismaModule, CarrierCapabilitiesModule, PlatformSettingsModule],
  providers: [
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
    {
      provide: GhnClient,
      inject: [APP_CONFIG, PrismaService, CarrierVault, CapabilityRegistry],
      useFactory: (
        config: AppConfig,
        db: PrismaService,
        vault: CarrierVault,
        registry: CapabilityRegistry
      ) =>
        config.CARRIER_MODE === 'live'
          ? new GhnClient(
              config.GHN_API_BASE_URL,
              accountCredentials(db, vault, registry, 'GHN', config)
            )
          : null,
    },
    {
      provide: JtClient,
      inject: [
        APP_CONFIG,
        PrismaService,
        CarrierVault,
        CapabilityRegistry,
        PlatformSettingsRuntime,
      ],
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
    {
      provide: GhtkClient,
      inject: [APP_CONFIG, PrismaService, CarrierVault, CapabilityRegistry],
      useFactory: (
        config: AppConfig,
        db: PrismaService,
        vault: CarrierVault,
        registry: CapabilityRegistry
      ) =>
        config.CARRIER_MODE === 'live'
          ? new GhtkClient(
              config.GHTK_API_BASE_URL,
              config.GHTK_CLIENT_SOURCE,
              accountCredentials(db, vault, registry, 'GHTK')
            )
          : null,
    },
    {
      provide: ViettelPostClient,
      inject: [APP_CONFIG, PrismaService, CarrierVault, CapabilityRegistry],
      useFactory: (
        config: AppConfig,
        db: PrismaService,
        vault: CarrierVault,
        registry: CapabilityRegistry
      ) =>
        config.CARRIER_MODE === 'live'
          ? new ViettelPostClient(
              config.VTP_API_BASE_URL,
              accountCredentials(db, vault, registry, 'VIETTEL_POST')
            )
          : null,
    },
    {
      provide: ViettelStatus,
      inject: [ViettelPostClient, PrismaService, CarrierVault, CapabilityRegistry],
      useFactory: (
        vtp: ViettelPostClient | null,
        db: PrismaService,
        vault: CarrierVault,
        registry: CapabilityRegistry
      ) => (vtp ? new ViettelStatus(db, vault, registry, vtp.environment) : null),
    },
    {
      provide: CARRIER_PROBE,
      inject: [GhnClient, JtClient, ViettelPostClient, GhtkClient],
      useFactory: (
        ghn: GhnClient | null,
        jt: JtClient | null,
        vtp: ViettelPostClient | null,
        ghtk: GhtkClient | null
      ): CarrierProbes =>
        ghn && jt && vtp && ghtk
          ? {
              // GHTK has its own probe (accountProbe); GHN, J&T and Viettel Post route here.
              ghtk,
              supportsJt: true,
              jtCertificationPending: !jt.configured,
              canProbe: (environment, code) =>
                code === 'JT'
                  ? jt.configured && jt.environment === environment
                  : code !== undefined && isViettelPost(code)
                    ? vtp.canProbe(environment)
                    : ghn.canProbe(environment),
              probe: (input, signal) =>
                input.carrierCode === 'JT'
                  ? jt.probe(input, signal)
                  : input.carrierCode !== undefined && isViettelPost(input.carrierCode)
                    ? vtp.probe(input, signal)
                    : ghn.probe(input, signal),
            }
          : new GhnProbe({}),
    },
    binding<CarrierCreateGateway>(
      CARRIER_CREATE_GATEWAY,
      (client, jt, vtp, ghtk) => {
        const ghn = new GhnCreateGateway(client);
        return {
          // FEAT-CAR-11 / FEAT-CAR-12 D10: each carrier's configured environment is checked before
          // the draft claim, like J&T.
          environmentFor: (code) =>
            code === 'JT'
              ? jt.client.environment
              : code === 'GHTK'
                ? ghtk.environment
                : isViettelPost(code)
                  ? vtp.client.environment
                  : ghn.environment,
          supportsCreate: (code) =>
            code === 'JT'
              ? jt.client.configured
              : code === 'GHTK'
                ? ghtkLive(ghtk)
                : isViettelPost(code) || ghn.supportsCreate(code),
          configurationIssue: (code) =>
            code === 'JT' && !jt.client.configured
              ? unconfigured.message
              : code === 'GHTK'
                ? ghtk.configurationError
                : undefined,
          create: (r) =>
            r.carrier_code === 'JT'
              ? jt.create(r)
              : r.carrier_code === 'GHTK'
                ? ghtk.create(r)
                : isViettelPost(r.carrier_code)
                  ? vtp.client.create(r)
                  : ghn.create(r),
          supportsLookup: (code) =>
            code === 'GHTK' ? ghtkLive(ghtk) : isViettelPost(code) || ghn.supportsLookup(code),
          lookup: (r) =>
            r.carrier_code === 'JT'
              ? Promise.resolve({ kind: 'UNSUPPORTED' })
              : r.carrier_code === 'GHTK'
                ? ghtk.lookupCreate(r)
                : isViettelPost(r.carrier_code)
                  ? vtp.status.byReference(r)
                  : ghn.lookup(r),
        };
      },
      UnconfirmedCarrierGateway
    ),
    binding<CarrierCancelGateway>(
      CARRIER_CANCEL_GATEWAY,
      (client, jt, vtp, ghtk) => {
        const ghn = new GhnCancelGateway(client);
        return {
          supportsCancel: (code) =>
            code === 'JT'
              ? jt.client.configured
              : code === 'GHTK'
                ? ghtkLive(ghtk)
                : isViettelPost(code) || ghn.supportsCancel(code),
          supportsLookup: (code) =>
            code === 'JT'
              ? jt.client.configured
              : code === 'GHTK'
                ? ghtkLive(ghtk)
                : isViettelPost(code) || ghn.supportsLookup(code),
          cancel: (r, signal) =>
            r.carrier_code === 'JT'
              ? jt.cancel(r, signal)
              : r.carrier_code === 'GHTK'
                ? ghtk.cancel(r, signal)
                : isViettelPost(r.carrier_code)
                  ? vtp.client.cancel(r, signal)
                  : ghn.cancel(r, signal),
          lookup: (r, signal) =>
            r.carrier_code === 'JT'
              ? jt.cancelState(r, signal)
              : r.carrier_code === 'GHTK'
                ? ghtk.lookupCancel(r, signal)
                : isViettelPost(r.carrier_code)
                  ? vtp.status.detail(r)
                  : ghn.lookup(r, signal),
        };
      },
      UnconfirmedCancelGateway
    ),
    binding<CarrierUpdateGateway>(
      CARRIER_UPDATE_GATEWAY,
      (client) => new GhnUpdateGateway(client),
      UnconfirmedCarrierUpdateGateway
    ),
    {
      provide: CARRIER_LABEL_GATEWAY,
      inject: [GhnClient, JtClient, GhtkClient, ViettelPostClient],
      useFactory: (
        ghn: GhnClient | null,
        jt: JtClient | null,
        ghtk: GhtkClient | null,
        vtp: ViettelPostClient | null
      ) => carrierLabelGateway(ghn, jt, CARRIER_LABEL_DOCUMENT_ACTIVE, { ghtk, vtp }),
    },
  ],
  exports: [
    APP_CONFIG,
    GhnClient,
    GhtkClient,
    JtClient,
    ViettelStatus,
    ViettelPostClient,
    CarrierVault,
    CARRIER_PROBE,
    CARRIER_CREATE_GATEWAY,
    CARRIER_CANCEL_GATEWAY,
    CARRIER_LABEL_GATEWAY,
    CARRIER_UPDATE_GATEWAY,
  ],
})
export class GhnModule {}
