import type { Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { EXPIRED, settle, within } from '../shipment-cancel/cancel-gateway';
import { clientReference } from '../shipment-create/shipment-create-policy';
import {
  LABEL_DEADLINE_MS,
  normalizeCarrierLabel,
  type CarrierDocument,
  type CarrierLabelGateway,
  type CarrierLabelRequest,
} from './label-carrier-gateway';

type Waybill = {
  shipment_id: string;
  carrier_code: string;
  carrier_account_id: string;
  tracking_code: string;
};

/**
 * D10 point 2: the carrier request for an already authorised, scoped and printable shipment, or null
 * when no carrier is asked: no wired adapter for the carrier, an account of this shop without an
 * environment, or a LABEL capability the registry refuses. Read in the caller's snapshot.
 */
export async function carrierLabelTarget(
  tx: Prisma.TransactionClient,
  registry: Pick<CapabilityRegistry, 'check'>,
  gateway: CarrierLabelGateway,
  merchant_id: string,
  waybill: Waybill
): Promise<CarrierLabelRequest | null> {
  if (!gateway.supportsLabel(waybill.carrier_code)) return null;
  const account = await tx.carrierAccount.findFirst({
    where: { id: waybill.carrier_account_id, merchant_id },
    select: { environment: true },
  });
  if (!account?.environment) return null;
  const decision = await registry.check(tx, {
    merchant_id,
    account_id: waybill.carrier_account_id,
    capability: 'LABEL',
  });
  if (!decision.allowed) return null;
  let createReference: string | undefined;
  if (waybill.carrier_code === 'JT') {
    const command = await tx.shipmentCreateCommand.findFirst({
      where: {
        merchant_id,
        carrier_account_id: waybill.carrier_account_id,
        shipment_id: waybill.shipment_id,
        waybill_code: waybill.tracking_code,
        status: 'CREATED',
      },
      select: { id: true },
    });
    if (!command) return null;
    createReference = clientReference(command.id);
  }
  return Object.freeze({
    ...(createReference && { create_reference: createReference }),
    merchant_id,
    carrier_account_id: waybill.carrier_account_id,
    carrier_code: waybill.carrier_code,
    environment: account.environment,
    tracking_code: waybill.tracking_code,
  });
}

/**
 * D10 points 3 to 5: one bounded carrier call, made after the snapshot. Returns the normalised
 * document, or null (the caller serves the normalized label) after a throw, a rejection, the deadline
 * (the call's signal is aborted) or an unusable answer; a fallback logs its reason class only.
 */
export async function fetchCarrierLabel(
  gateway: CarrierLabelGateway,
  request: CarrierLabelRequest,
  ms = LABEL_DEADLINE_MS
): Promise<CarrierDocument | null> {
  const controller = new AbortController();
  const answer = await within(
    settle(
      () => gateway.getLabel(request, controller.signal),
      (raw) => normalizeCarrierLabel(raw, request.tracking_code),
      null
    ),
    ms
  );
  if (answer === EXPIRED) controller.abort();
  if (answer && answer !== EXPIRED) return answer;
  console.warn(
    formatStructuredLog({
      level: 'warn',
      service: 'api',
      message: 'Carrier label unavailable, normalized label served',
      metadata: { reason: answer === EXPIRED ? 'DEADLINE' : 'UNUSABLE_ANSWER' },
    })
  );
  return null;
}
