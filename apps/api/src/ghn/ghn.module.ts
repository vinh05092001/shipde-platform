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

import { ViettelPostClient, isViettelPost } from '../viettel-post/viettel-client';
import { ViettelStatus } from '../viettel-post/viettel-status';

/**
 * FEAT-CAR-10 D6, extended to J&T by FEAT-CAR-13 D7 and to Viettel Post by FEAT-CAR-12 D9: a live
 * carrier label document stays off until FEAT-LBL-01 Slice C ships the screen that shows a CARRIER
 * answer and its permission tests pass. While off, the label port binds the unconfirmed gateway,
 * never asks GHN, J&T or Viettel Post and the read serves the SHIPDE_NORMALIZED label the web
 * decoder accepts.
 */
export const CARRIER_LABEL_DOCUMENT_ACTIVE: boolean = false;

/** The GHN label port for live mode: GHN only when the document switch is on, otherwise unconfirmed. */
export function ghnLabelGateway(client: GhnClient | null, active = CARRIER_LABEL_DOCUMENT_ACTIVE) {
  return client && active ? new GhnLabelGateway(client) : new UnconfirmedLabelGateway();
}

/**
 * The label port for live mode: dispatches GHN, J&T and Viettel Post by carrier only when the switch
 * is on. Without a Viettel Post client its labels stay unsupported.
 */
export function carrierLabelGateway(
  ghn: GhnClient | null,
  jt: JtClient | null,
  active = CARRIER_LABEL_DOCUMENT_ACTIVE,
  vtp: ViettelPostClient | null = null
): CarrierLabelGateway {
  if (!ghn || !jt || !active) return new UnconfirmedLabelGateway();
  const ghnLabel = new GhnLabelGateway(ghn);
  const jtLabel = new JtGateways(jt);
  return {
    supportsLabel: (code) =>
      code === 'JT'
        ? jt.configured
        : isViettelPost(code)
          ? vtp !== null
          : ghnLabel.supportsLabel(code),
    getLabel: (r, signal) =>
      r.carrier_code === 'JT'
        ? jtLabel.label(r, signal)
        : isViettelPost(r.carrier_code)
          ? vtp
            ? vtp.label(r, signal)
            : Promise.resolve({ kind: 'NOT_SENT' })
          : ghnLabel.getLabel(r, signal),
  };
}

type ViettelPost = { client: ViettelPostClient; status: ViettelStatus };

function binding<T>(
  provide: symbol,
  live: (ghn: GhnClient, jt: JtGateways, vtp: ViettelPost) => T,
  Disabled: new () => T
) {
  return {
    provide,
    inject: [GhnClient, JtClient, ViettelPostClient, ViettelStatus],
    useFactory: (
      ghn: GhnClient | null,
      jt: JtClient | null,
      vtp: ViettelPostClient | null,
      status: ViettelStatus | null
    ) =>
      ghn && jt && vtp && status
        ? live(ghn, new JtGateways(jt), { client: vtp, status })
        : new Disabled(),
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
      inject: [GhnClient, JtClient, ViettelPostClient],
      useFactory: (
        ghn: GhnClient | null,
        jt: JtClient | null,
        vtp: ViettelPostClient | null
      ): CarrierProbe =>
        ghn && jt && vtp
          ? {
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
      (client, jt, vtp) => {
        const ghn = new GhnCreateGateway(client);
        return {
          // FEAT-CAR-12 D10: each carrier's configured environment is checked before the draft claim.
          environmentFor: (code) =>
            code === 'JT'
              ? jt.client.environment
              : isViettelPost(code)
                ? vtp.client.environment
                : ghn.environment,
          supportsCreate: (code) =>
            code === 'JT' ? jt.client.configured : isViettelPost(code) || ghn.supportsCreate(code),
          configurationIssue: (code) =>
            code === 'JT' && !jt.client.configured ? unconfigured.message : undefined,
          create: (r) =>
            r.carrier_code === 'JT'
              ? jt.create(r)
              : isViettelPost(r.carrier_code)
                ? vtp.client.create(r)
                : ghn.create(r),
          supportsLookup: (code) => isViettelPost(code) || ghn.supportsLookup(code),
          lookup: (r) =>
            r.carrier_code === 'JT'
              ? Promise.resolve({ kind: 'UNSUPPORTED' })
              : isViettelPost(r.carrier_code)
                ? vtp.status.byReference(r)
                : ghn.lookup(r),
        };
      },
      UnconfirmedCarrierGateway
    ),
    binding<CarrierCancelGateway>(
      CARRIER_CANCEL_GATEWAY,
      (client, jt, vtp) => {
        const ghn = new GhnCancelGateway(client);
        return {
          supportsCancel: (code) =>
            code === 'JT' ? jt.client.configured : isViettelPost(code) || ghn.supportsCancel(code),
          supportsLookup: (code) =>
            code === 'JT' ? jt.client.configured : isViettelPost(code) || ghn.supportsLookup(code),
          cancel: (r, signal) =>
            r.carrier_code === 'JT'
              ? jt.cancel(r, signal)
              : isViettelPost(r.carrier_code)
                ? vtp.client.cancel(r, signal)
                : ghn.cancel(r, signal),
          lookup: (r, signal) =>
            r.carrier_code === 'JT'
              ? jt.cancelState(r, signal)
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
      inject: [GhnClient, JtClient, ViettelPostClient],
      useFactory: (ghn: GhnClient | null, jt: JtClient | null, vtp: ViettelPostClient | null) =>
        carrierLabelGateway(ghn, jt, CARRIER_LABEL_DOCUMENT_ACTIVE, vtp),
    },
  ],
  exports: [
    APP_CONFIG,
    JtClient,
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
