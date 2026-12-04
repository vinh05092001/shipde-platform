import type { ShipmentCreateCommand } from '@prisma/client';
import { inScopeSnapshot } from '../orders/order-scope';
import type { PrismaService } from '../prisma/prisma.service';
import { normalizeLookup, withDeadline, type CarrierCreateGateway } from './carrier-create-gateway';
import { activeAccount, lookupRequest } from './shipment-create-account';
import { auditCommand } from './shipment-create-audit';
import { notifyCreateUnknown } from './shipment-create-notify';
import { reconcileStep, type CommandStatus, type ReconcileStep } from './shipment-create-policy';
import { materialiseShipment } from './shipment-materialise';

export type Result = {
  status: CommandStatus;
  waybill_code: string | null;
  failure_code: string | null;
};
export const UNKNOWN: Result = {
  status: 'CREATE_OUTCOME_UNKNOWN',
  waybill_code: null,
  failure_code: null,
};
/** Who records an outcome: the correlation id for audit and the acting user (null: the reconciler). */
export type SettleCtx = { cid: string; user_id: string | null };
/**
 * `manual`: the outcome waits for a person afterwards. `person`: a person settles a command that
 * waited for one (D12); otherwise only a command no person is waiting on moves.
 */
export type SettleMode = { manual?: boolean; person?: boolean };
const UNANSWERED = { kind: 'UNKNOWN' } as const;

/** The attempt a writer holds: a late answer for a superseded attempt matches nothing. */
export function openWhere(command: ShipmentCreateCommand, person = false) {
  return {
    id: command.id,
    merchant_id: command.merchant_id,
    attempt: command.attempt,
    manual_reconciliation: person,
  };
}

export function readCommand(db: PrismaService, command: ShipmentCreateCommand) {
  return inScopeSnapshot(db, (tx) =>
    tx.shipmentCreateCommand.findFirstOrThrow({
      where: { id: command.id, merchant_id: command.merchant_id },
    })
  );
}

/**
 * Records an outcome for the attempt the caller holds with a conditional update, so a late or
 * concurrent writer changes nothing. In the same snapshot the draft mirrors the status, a CREATED
 * command gets its `shipments` row (D11), a first unknown outcome of an attempt writes its
 * create_unknown notice (D14), and the audit row names the acting user.
 */
export function settleCommand(
  db: PrismaService,
  command: ShipmentCreateCommand,
  result: Result,
  ctx: SettleCtx,
  { manual = false, person = false }: SettleMode = {}
) {
  if (!person && command.status === result.status && !manual) return readCommand(db, command);
  const { merchant_id } = command;
  const from = person ? ['CREATE_OUTCOME_UNKNOWN'] : ['CREATING', 'CREATE_OUTCOME_UNKNOWN'];
  return inScopeSnapshot(db, async (tx) => {
    const moved = await tx.shipmentCreateCommand.updateMany({
      where: { ...openWhere(command, person), status: { in: from } },
      data: { ...result, manual_reconciliation: manual, updated_at: new Date() },
    });
    const find = () =>
      tx.shipmentCreateCommand.findFirstOrThrow({ where: { id: command.id, merchant_id } });
    let now = await find();
    if (moved.count !== 1) return now;
    await tx.shipmentDraft.updateMany({
      where: { id: command.draft_id, merchant_id },
      data: {
        status: result.status,
        ...(ctx.user_id && { updated_by: ctx.user_id }),
        updated_at: new Date(),
      },
    });
    const facts: Record<string, unknown> = {
      status: result.status,
      failure_code: result.failure_code,
      manual_reconciliation: manual,
    };
    if (result.status === 'CREATED' && result.waybill_code) {
      const shipment = await materialiseShipment(tx, now, result.waybill_code, ctx.user_id);
      facts.materialised = shipment !== null;
      if (shipment) now = await find();
    }
    if (result.status === 'CREATE_OUTCOME_UNKNOWN')
      facts.notified = await notifyCreateUnknown(tx, now, ctx.cid);
    const action = person ? 'SHIPMENT_CREATE_MANUAL_SETTLED' : 'SHIPMENT_CREATE_OUTCOME';
    await auditCommand(tx, merchant_id, ctx.user_id, action, now, ctx.cid, facts);
    return now;
  });
}

/**
 * Looks the command up at the carrier by client reference and applies the decision table
 * (BR-IDEM-02). No usable account or no lookup adapter is a null lookup, which means a person.
 */
export async function lookupStep(
  db: PrismaService,
  gateway: CarrierCreateGateway,
  command: ShipmentCreateCommand
): Promise<ReconcileStep> {
  const account = await inScopeSnapshot(db, (tx) =>
    activeAccount(tx, command.merchant_id, command.carrier_account_id)
  );
  const request = account && lookupRequest(gateway, command, account);
  const lookup = request
    ? await withDeadline(() => gateway.lookup(request), normalizeLookup, UNANSWERED)
    : null;
  return reconcileStep(lookup, command.attempt, command.claimed_at, Date.now());
}
