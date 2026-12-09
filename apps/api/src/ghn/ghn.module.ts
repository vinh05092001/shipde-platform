import { Module } from '@nestjs/common';
import { validateConfig, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CARRIER_PROBE, GhnProbe } from '../carrier-accounts/carrier-probe';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import {
  CARRIER_CREATE_GATEWAY,
  UnconfirmedCarrierGateway,
} from '../shipment-create/carrier-create-gateway';
import {
  CARRIER_CANCEL_GATEWAY,
  UnconfirmedCancelGateway,
} from '../shipment-cancel/cancel-gateway';
import {
  CARRIER_UPDATE_GATEWAY,
  UnconfirmedCarrierUpdateGateway,
} from '../shipment-update/carrier-update-gateway';
import { CARRIER_LABEL_GATEWAY, UnconfirmedLabelGateway } from '../labels/label-carrier-gateway';
import { GhnClient } from './ghn-client';
import { GhtkClient } from '../ghtk/ghtk-client';
import { accountCredentials } from './ghn-credentials';
import {
  GhnCreateGateway,
  GhnCancelGateway,
  GhnLabelGateway,
  GhnUpdateGateway,
} from './ghn-gateways';

function binding(
  provide: symbol,
  Live: new (client: GhnClient, ghtk?: GhtkClient) => object,
  Disabled: new () => object
) {
  return {
    provide,
    inject: [GhnClient, GhtkClient],
    useFactory: (client: GhnClient | null, ghtk: GhtkClient | null) =>
      client ? new Live(client, ghtk ?? undefined) : new Disabled(),
  };
}

@Module({
  imports: [PrismaModule, CarrierCapabilitiesModule],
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
          ? new GhnClient(config.GHN_API_BASE_URL, accountCredentials(db, vault, registry))
          : null,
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
      provide: CARRIER_PROBE,
      inject: [GhnClient, GhtkClient],
      useFactory: (client: GhnClient | null, ghtk: GhtkClient | null) => {
        const ghn = client ?? new GhnProbe({});
        return {
          canProbe: ghn.canProbe.bind(ghn),
          probe: ghn.probe.bind(ghn),
          ghtk: ghtk ?? undefined,
        };
      },
    },
    binding(CARRIER_CREATE_GATEWAY, GhnCreateGateway, UnconfirmedCarrierGateway),
    binding(CARRIER_CANCEL_GATEWAY, GhnCancelGateway, UnconfirmedCancelGateway),
    binding(CARRIER_UPDATE_GATEWAY, GhnUpdateGateway, UnconfirmedCarrierUpdateGateway),
    binding(CARRIER_LABEL_GATEWAY, GhnLabelGateway, UnconfirmedLabelGateway),
  ],
  exports: [
    CarrierVault,
    CARRIER_PROBE,
    CARRIER_CREATE_GATEWAY,
    CARRIER_CANCEL_GATEWAY,
    CARRIER_LABEL_GATEWAY,
    CARRIER_UPDATE_GATEWAY,
  ],
})
export class GhnModule {}
