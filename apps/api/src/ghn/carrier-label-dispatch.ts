import type { GhtkClient } from '../ghtk/ghtk-client';
import type { JtClient } from '../jt/jt-client';
import { JtGateways } from '../jt/jt-gateways';
import { type CarrierLabelGateway, UnconfirmedLabelGateway } from '../labels/label-carrier-gateway';
import { type ViettelPostClient, isViettelPost } from '../viettel-post/viettel-client';
import type { GhnClient } from './ghn-client';
import { GhnLabelGateway } from './ghn-gateways';

/**
 * FEAT-CAR-10 D6, extended to J&T by FEAT-CAR-13 D7 and to Viettel Post by FEAT-CAR-12 D9: a live
 * carrier label document stays off until FEAT-LBL-01 Slice C ships the screen that shows a CARRIER
 * answer and its permission tests pass. While off, the label port binds the unconfirmed gateway,
 * never asks GHN, J&T or Viettel Post and the read serves the SHIPDE_NORMALIZED label the web
 * decoder accepts.
 */
export const CARRIER_LABEL_DOCUMENT_ACTIVE: boolean = false;

/** FEAT-CAR-11 D1: GHTK is live only with the platform partner code configured. */
export const ghtkLive = (ghtk: GhtkClient) => !ghtk.configurationError;

/** The GHN label port for live mode: GHN only when the document switch is on, otherwise unconfirmed. */
export function ghnLabelGateway(client: GhnClient | null, active = CARRIER_LABEL_DOCUMENT_ACTIVE) {
  return client && active ? new GhnLabelGateway(client) : new UnconfirmedLabelGateway();
}

/**
 * The label port for live mode: dispatches GHN, J&T, GHTK and Viettel Post by carrier only when the
 * switch is on. FEAT-CAR-11 follows FEAT-CAR-10 D6: GHTK is never asked for a document while the
 * switch is off. Without a GHTK or Viettel Post client that carrier's labels stay unsupported.
 */
export function carrierLabelGateway(
  ghn: GhnClient | null,
  jt: JtClient | null,
  active = CARRIER_LABEL_DOCUMENT_ACTIVE,
  carriers: { ghtk?: GhtkClient | null; vtp?: ViettelPostClient | null } = {}
): CarrierLabelGateway {
  if (!ghn || !jt || !active) return new UnconfirmedLabelGateway();
  const { ghtk = null, vtp = null } = carriers;
  const ghnLabel = new GhnLabelGateway(ghn);
  const jtLabel = new JtGateways(jt);
  return {
    supportsLabel: (code) =>
      code === 'JT'
        ? jt.configured
        : code === 'GHTK'
          ? !!ghtk && ghtkLive(ghtk)
          : isViettelPost(code)
            ? vtp !== null
            : ghnLabel.supportsLabel(code),
    getLabel: (r, signal) =>
      r.carrier_code === 'JT'
        ? jtLabel.label(r, signal)
        : r.carrier_code === 'GHTK'
          ? ghtk
            ? ghtk.label(r, signal)
            : Promise.resolve({ kind: 'NOT_SENT' })
          : isViettelPost(r.carrier_code)
            ? vtp
              ? vtp.label(r, signal)
              : Promise.resolve({ kind: 'NOT_SENT' })
            : ghnLabel.getLabel(r, signal),
  };
}
