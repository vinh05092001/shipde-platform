import { Module } from '@nestjs/common';
import { validateConfig, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CARRIER_PROBE, GhnProbe, type CarrierProbe } from '../carrier-accounts/carrier-probe';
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
import {
  CARRIER_LABEL_GATEWAY,
  type CarrierLabelGateway,
  UnconfirmedLabelGateway,
} from '../labels/label-carrier-gateway';
import { GhnClient } from './ghn-client';
import { accountCredentials } from './ghn-credentials';
import {
  GhnCreateGateway,
  GhnCancelGateway,
  GhnLabelGateway,
  GhnUpdateGateway,
} from './ghn-gateways';

function binding<T>(
  provide: symbol,
  live: (ghn: GhnClient, jt: JtGateways) => T,
  Disabled: new () => T
) {
  return {
    provide,
    inject: [GhnClient, JtClient],
    useFactory: (ghn: GhnClient | null, jt: JtClient | null) =>
      ghn && jt ? live(ghn, new JtGateways(jt)) : new Disabled(),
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
      provide: JtClient,
      inject: [APP_CONFIG, PrismaService, CarrierVault, CapabilityRegistry],
      useFactory: (
        config: AppConfig,
        db: PrismaService,
        vault: CarrierVault,
        registry: CapabilityRegistry
      ) =>
        config.CARRIER_MODE === 'live'
          ? new JtClient(config, openJtShop(db, vault, registry))
          : null,
    },
    {
      provide: CARRIER_PROBE,
      inject: [GhnClient, JtClient],
      useFactory: (ghn: GhnClient | null, jt: JtClient | null): CarrierProbe =>
        ghn && jt
          ? {
              supportsJt: true,
              jtCertificationPending: !jt.configured,
              canProbe: (environment, code) =>
                code === 'JT'
                  ? jt.configured && jt.environment === environment
                  : ghn.canProbe(environment),
              probe: (input, signal) =>
                input.carrierCode === 'JT' ? jt.probe(input, signal) : ghn.probe(input, signal),
            }
          : new GhnProbe({}),
    },
    binding<CarrierCreateGateway>(
      CARRIER_CREATE_GATEWAY,
      (client, jt) => {
        const ghn = new GhnCreateGateway(client);
        return {
          supportsCreate: (code) =>
            code === 'JT' ? jt.client.configured : ghn.supportsCreate(code),
          configurationIssue: (code) =>
            code === 'JT' && !jt.client.configured ? unconfigured.message : undefined,
          create: (r) => (r.carrier_code === 'JT' ? jt.create(r) : ghn.create(r)),
          supportsLookup: ghn.supportsLookup,
          lookup: (r) =>
            r.carrier_code === 'JT' ? Promise.resolve({ kind: 'UNKNOWN' }) : ghn.lookup(r),
        };
      },
      UnconfirmedCarrierGateway
    ),
    binding<CarrierCancelGateway>(
      CARRIER_CANCEL_GATEWAY,
      (client, jt) => {
        const ghn = new GhnCancelGateway(client);
        return {
          supportsCancel: (code) =>
            code === 'JT' ? jt.client.configured : ghn.supportsCancel(code),
          supportsLookup: (code) =>
            code === 'JT' ? jt.client.configured : ghn.supportsLookup(code),
          cancel: (r, signal) =>
            r.carrier_code === 'JT' ? jt.cancel(r, signal) : ghn.cancel(r, signal),
          lookup: (r, signal) =>
            r.carrier_code === 'JT' ? jt.cancelState(r, signal) : ghn.lookup(r, signal),
        };
      },
      UnconfirmedCancelGateway
    ),
    binding<CarrierUpdateGateway>(
      CARRIER_UPDATE_GATEWAY,
      (client) => new GhnUpdateGateway(client),
      UnconfirmedCarrierUpdateGateway
    ),
    binding<CarrierLabelGateway>(
      CARRIER_LABEL_GATEWAY,
      (client, jt) => {
        const ghn = new GhnLabelGateway(client);
        return {
          supportsLabel: (code) => (code === 'JT' ? jt.client.configured : ghn.supportsLabel(code)),
          getLabel: (r, signal) =>
            r.carrier_code === 'JT' ? jt.label(r, signal) : ghn.getLabel(r, signal),
        };
      },
      UnconfirmedLabelGateway
    ),
  ],
  exports: [
    JtClient,
    CarrierVault,
    CARRIER_PROBE,
    CARRIER_CREATE_GATEWAY,
    CARRIER_CANCEL_GATEWAY,
    CARRIER_LABEL_GATEWAY,
    CARRIER_UPDATE_GATEWAY,
  ],
})
export class GhnModule {}
