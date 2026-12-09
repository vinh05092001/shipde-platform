import { Module } from '@nestjs/common';
import { validateConfig, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CARRIER_PROBE, GhnProbe, type CarrierProbe } from '../carrier-accounts/carrier-probe';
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

import { ViettelPostClient, isViettelPost } from '../viettel-post/viettel-client';
import { ViettelStatus } from '../viettel-post/viettel-status';

const liveCarrier = (code: string) => code === 'GHN' || isViettelPost(code);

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
      inject: [GhnClient, ViettelPostClient],
      useFactory: (ghn: GhnClient | null, vtp: ViettelPostClient | null): CarrierProbe => {
        if (!ghn || !vtp) return new GhnProbe({});
        const select = (code = 'GHN') => (isViettelPost(code) ? vtp : code === 'GHN' ? ghn : null);
        return {
          canProbe: (environment, code) => select(code)?.canProbe(environment) ?? false,
          probe: (input, signal) =>
            select(input.carrierCode)?.probe(input, signal) ??
            Promise.resolve({ kind: 'UNAVAILABLE' }),
        };
      },
    },
    {
      provide: CARRIER_CREATE_GATEWAY,
      inject: [GhnClient, ViettelPostClient, ViettelStatus],
      useFactory: (
        ghn: GhnClient | null,
        vtp: ViettelPostClient | null,
        status: ViettelStatus | null
      ): CarrierCreateGateway => {
        if (!ghn || !vtp || !status) return new UnconfirmedCarrierGateway();
        const gateway = new GhnCreateGateway(ghn);
        return {
          supportsCreate: liveCarrier,
          supportsLookup: liveCarrier,
          create: (r) => (isViettelPost(r.carrier_code) ? vtp.create(r) : gateway.create(r)),
          lookup: (r) =>
            isViettelPost(r.carrier_code) ? status.byReference(r) : gateway.lookup(r),
        };
      },
    },
    {
      provide: CARRIER_CANCEL_GATEWAY,
      inject: [GhnClient, ViettelPostClient, ViettelStatus],
      useFactory: (
        ghn: GhnClient | null,
        vtp: ViettelPostClient | null,
        status: ViettelStatus | null
      ): CarrierCancelGateway => {
        if (!ghn || !vtp || !status) return new UnconfirmedCancelGateway();
        const gateway = new GhnCancelGateway(ghn);
        return {
          supportsCancel: liveCarrier,
          supportsLookup: liveCarrier,
          cancel: (r, signal) =>
            isViettelPost(r.carrier_code) ? vtp.cancel(r, signal) : gateway.cancel(r, signal),
          lookup: (r, signal) =>
            isViettelPost(r.carrier_code) ? status.detail(r) : gateway.lookup(r, signal),
        };
      },
    },
    {
      provide: CARRIER_LABEL_GATEWAY,
      inject: [GhnClient, ViettelPostClient],
      useFactory: (ghn: GhnClient | null, vtp: ViettelPostClient | null): CarrierLabelGateway => {
        if (!ghn || !vtp) return new UnconfirmedLabelGateway();
        const gateway = new GhnLabelGateway(ghn);
        return {
          supportsLabel: liveCarrier,
          getLabel: (r, signal) =>
            isViettelPost(r.carrier_code) ? vtp.label(r, signal) : gateway.getLabel(r, signal),
        };
      },
    },
    {
      provide: CARRIER_UPDATE_GATEWAY,
      inject: [GhnClient],
      useFactory: (ghn: GhnClient | null) =>
        ghn ? new GhnUpdateGateway(ghn) : new UnconfirmedCarrierUpdateGateway(),
    },
  ],
  exports: [
    APP_CONFIG,
    ViettelStatus,
    CarrierVault,
    CARRIER_PROBE,
    CARRIER_CREATE_GATEWAY,
    CARRIER_CANCEL_GATEWAY,
    CARRIER_LABEL_GATEWAY,
    CARRIER_UPDATE_GATEWAY,
  ],
})
export class GhnModule {}
