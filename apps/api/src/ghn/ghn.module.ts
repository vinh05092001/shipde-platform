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
import { accountCredentials } from './ghn-credentials';
import {
  GhnCreateGateway,
  GhnCancelGateway,
  GhnLabelGateway,
  GhnUpdateGateway,
} from './ghn-gateways';

/**
 * FEAT-CAR-10 D6: the live GHN label document stays off until FEAT-LBL-01 Slice C ships the screen
 * that shows a CARRIER answer and its permission tests pass. While off, the label read binds the
 * unconfirmed gateway, never asks GHN and serves the SHIPDE_NORMALIZED label the web decoder accepts.
 */
export const GHN_LABEL_DOCUMENT_ACTIVE: boolean = false;

/** The label port for live mode: GHN only when the document switch is on, otherwise unconfirmed. */
export function ghnLabelGateway(client: GhnClient | null, active = GHN_LABEL_DOCUMENT_ACTIVE) {
  return client && active ? new GhnLabelGateway(client) : new UnconfirmedLabelGateway();
}

function binding(
  provide: symbol,
  Live: new (client: GhnClient) => object,
  Disabled: new () => object
) {
  return {
    provide,
    inject: [GhnClient],
    useFactory: (client: GhnClient | null) => (client ? new Live(client) : new Disabled()),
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
      provide: CARRIER_PROBE,
      inject: [GhnClient],
      useFactory: (client: GhnClient | null) => client ?? new GhnProbe({}),
    },
    binding(CARRIER_CREATE_GATEWAY, GhnCreateGateway, UnconfirmedCarrierGateway),
    binding(CARRIER_CANCEL_GATEWAY, GhnCancelGateway, UnconfirmedCancelGateway),
    binding(CARRIER_UPDATE_GATEWAY, GhnUpdateGateway, UnconfirmedCarrierUpdateGateway),
    {
      provide: CARRIER_LABEL_GATEWAY,
      inject: [GhnClient],
      useFactory: (client: GhnClient | null) => ghnLabelGateway(client),
    },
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
