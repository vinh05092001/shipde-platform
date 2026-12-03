import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type ShipmentCancelRequest } from '@prisma/client';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { CapabilityRefusal } from '../carrier-capabilities/capability-check';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  CARRIER_CALL_LIMIT_MS,
  CARRIER_CANCEL_GATEWAY,
  CARRIER_DEADLINE_MS,
  EXPIRED,
  normalizeCancel,
  normalizeState,
  settle,
  within,
  type CancelOutcome,
  type CarrierCancelGateway,
  type CarrierCancelRequest,
  type FailureCode,
} from './cancel-gateway';
import {
  CANCELLABLE,
  OPEN_STATUSES,
  cancelInput,
  cancelKey,
  requestHash,
  type CancelInput,
} from './cancel-input';
import {
  MAX_ATTEMPTS,
  STALE_PENDING_MS,
  audit,
  authorizedShipment,
  carrierTarget as target,
  conflict,
  lockShipment,
  recordOutcome,
  requestView,
} from './cancel-store';

type Tx = Prisma.TransactionClient;
type Shipment = Awaited<ReturnType<typeof authorizedShipment>>;
type Live = Exclude<Plan, { kind: 'DONE' }>;
type Plan =
  | { kind: 'DONE'; id: string }
  | {
      kind: 'SEND' | 'RECONCILE';
      id: string;
      request: ShipmentCancelRequest;
      target: CarrierCancelRequest;
      /** RECONCILE: what a live carrier state records when no cancel may be sent now. */
      blocked?: CancelOutcome | null;
    };

const UNKNOWN: CancelOutcome = Object.freeze({ kind: 'OUTCOME_UNKNOWN' });
const REFUSAL: Record<CapabilityRefusal, FailureCode> = {
  UNSUPPORTED: 'CARRIER_UNSUPPORTED',
  PARTNER_CONFIRMATION_REQUIRED: 'CARRIER_PARTNER_CONFIRMATION_REQUIRED',
  TEMPORARILY_UNAVAILABLE: 'CARRIER_UNAVAILABLE',
};

const inProgress = (next_action: string) =>
  conflict('CANCEL_IN_PROGRESS', 'Vận đơn đang có yêu cầu hủy được xử lý', next_action, true);

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * FEAT-SHP-06 A1: a confirmed cancel of one shipment (D1). Three steps, so no transaction is held
 * open across the carrier call: (1) one repeatable-read snapshot authorises, locks the shipment,
 * checks state and capability and claims the request; (2) the carrier phase, aborted at its limit;
 * (3) a second snapshot records its outcome when it settles. The caller waits at most the deadline;
 * until the outcome is recorded the request stays PENDING, so nothing is sent for it again. A crash
 * leaves a PENDING request that a same-key retry reconciles against the carrier's state (D6).
 */
@Injectable()
export class ShipmentCancelService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: CapabilityRegistry,
    @Inject(CARRIER_CANCEL_GATEWAY) private readonly gateway: CarrierCancelGateway
  ) {}

  async cancel(actor: ActorContext, id: string, body: unknown, key: unknown, cid: string) {
    const idempotency_key = cancelKey(key);
    const input = cancelInput(body);
    const plan = await this.begin(actor, id, idempotency_key, input, cid);
    if (plan.kind !== 'DONE') {
      const recorded = this.dispatch(actor, plan, cid);
      // Past the wait the call is still in flight: the answer shows PENDING and the outcome is
      // recorded when the call settles, never discarded.
      if ((await within(recorded, CARRIER_DEADLINE_MS)) === EXPIRED)
        recorded.catch(() => undefined);
    }
    const data = await this.db.$transaction((tx) => requestView(tx, actor.merchantId, plan.id));
    return { data, meta: { correlation_id: cid } };
  }

  /**
   * D6: runs the carrier phase and records its outcome on the row still PENDING at this attempt. At
   * the limit the call is aborted and OUTCOME_UNKNOWN recorded; a confirmation that still arrives
   * afterwards (an adapter ignoring the abort) is applied to that unknown row, not discarded.
   */
  private async dispatch(actor: ActorContext, plan: Live, cid: string): Promise<void> {
    const abort = new AbortController();
    const record = (outcome: CancelOutcome, from?: 'OUTCOME_UNKNOWN') =>
      inScopeSnapshot(this.db, (tx) => recordOutcome(tx, actor, plan.request, outcome, cid, from));
    const phase = Promise.resolve()
      .then(() =>
        plan.kind === 'SEND'
          ? this.send(plan.target, abort.signal)
          : this.reconcile(plan.target, plan.blocked ?? null, abort.signal)
      )
      .catch(() => UNKNOWN);
    const outcome = await within(phase, CARRIER_CALL_LIMIT_MS);
    abort.abort();
    if (outcome !== EXPIRED) return record(outcome);
    await record(UNKNOWN);
    phase
      .then((late) => (late.kind === 'SUCCEEDED' ? record(late, 'OUTCOME_UNKNOWN') : undefined))
      .catch(() => undefined);
  }

  /** A concurrent first cancel of the same shipment or key surfaces as P2002: run once more. */
  private async begin(
    actor: ActorContext,
    id: string,
    key: string,
    input: CancelInput,
    cid: string
  ): Promise<Plan> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await inScopeSnapshot(this.db, (tx) => this.plan(tx, actor, id, key, input, cid));
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2) throw inProgress('RETRY_LATER');
      }
    }
  }

  private async plan(
    tx: Tx,
    actor: ActorContext,
    id: string,
    key: string,
    input: CancelInput,
    cid: string
  ): Promise<Plan> {
    const authorized = await authorizedShipment(this.rbac, tx, actor, id);
    const merchant_id = actor.merchantId;
    // D4: one cancel step per shipment at a time; the state below is read under the row lock.
    const current_status = await lockShipment(tx, merchant_id, authorized.id);
    const shipment = { ...authorized, current_status } as Shipment;
    const request_hash = requestHash(shipment.id, input);
    const prior = await tx.shipmentCancelRequest.findFirst({
      where: { merchant_id, idempotency_key: key },
    });
    if (prior) return this.replay(tx, actor, shipment, prior, request_hash, cid);
    const open = await tx.shipmentCancelRequest.findFirst({
      where: { merchant_id, shipment_id: shipment.id, status: { in: OPEN_STATUSES } },
      select: { id: true },
    });
    if (open) throw inProgress('RELOAD_SHIPMENT');
    if (shipment.current_status === 'CANCELLED')
      throw conflict('SHIPMENT_ALREADY_CANCELLED', 'Vận đơn đã được hủy', 'RELOAD_SHIPMENT');
    if (!CANCELLABLE.includes(shipment.current_status))
      throw conflict(
        'SHIPMENT_NOT_CANCELLABLE',
        'Vận đơn đã được lấy hàng, không thể hủy',
        'CONTACT_CARRIER'
      );
    const { environment, refusal } = await this.decide(tx, shipment);
    const request = await tx.shipmentCancelRequest.create({
      data: {
        id: randomUUID(),
        merchant_id,
        shipment_id: shipment.id,
        idempotency_key: key,
        request_hash,
        reason_code: input.reason_code,
        status: refusal ? 'MANUAL_REQUIRED' : 'PENDING',
        failure_code: refusal,
        requested_by: actor.userId,
      },
    });
    const action = refusal ? 'SHIPMENT_CANCEL_MANUAL_REQUIRED' : 'SHIPMENT_CANCEL_REQUESTED';
    await audit(tx, actor, action, request, cid, { failure_code: refusal });
    if (refusal) return { kind: 'DONE', id: request.id };
    return {
      kind: 'SEND',
      id: request.id,
      request,
      target: target(shipment, environment, request),
    };
  }

  /**
   * D4/D6: the key names one command. Another body is IDEMPOTENCY_CONFLICT; a settled request is
   * returned as recorded; an unknown outcome (or a PENDING one whose process died) is claimed for one
   * reconciliation; a live PENDING one is still in flight.
   */
  private async replay(
    tx: Tx,
    actor: ActorContext,
    shipment: Shipment,
    prior: ShipmentCancelRequest,
    request_hash: string,
    cid: string
  ): Promise<Plan> {
    if (prior.request_hash !== request_hash)
      throw conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho một yêu cầu hủy khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    const stale =
      prior.status === 'PENDING' && Date.now() - prior.updated_at.getTime() > STALE_PENDING_MS;
    if (prior.status === 'PENDING' && !stale) throw inProgress('RETRY_SAME_KEY_LATER');
    if ((prior.status !== 'OUTCOME_UNKNOWN' && !stale) || prior.attempt >= MAX_ATTEMPTS)
      return { kind: 'DONE', id: prior.id };
    const attempt = prior.attempt + 1;
    const claimed = await tx.shipmentCancelRequest.updateMany({
      where: { id: prior.id, status: prior.status, attempt: prior.attempt },
      data: { status: 'PENDING', attempt, updated_at: new Date() },
    });
    if (claimed.count !== 1) throw inProgress('RETRY_SAME_KEY_LATER');
    const request = { ...prior, status: 'PENDING', attempt };
    await audit(tx, actor, 'SHIPMENT_CANCEL_RECONCILE', request, cid);
    // A resend needs the same checks as a first send: before pickup, and the capability still allowed.
    const { environment, refusal } = await this.decide(tx, shipment);
    const blocked: CancelOutcome | null = !CANCELLABLE.includes(shipment.current_status)
      ? { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' }
      : refusal
        ? { kind: 'NOT_SENT', failure_code: refusal }
        : null;
    const reconcile = target(shipment, environment, request);
    return { kind: 'RECONCILE', id: prior.id, request, target: reconcile, blocked };
  }

  /**
   * D5: the carrier capability decides before any call. No environment on the account, no wired
   * adapter, or a refused or unverified CANCEL capability is the safe fallback: the request is
   * recorded MANUAL_REQUIRED and the shipment is left as it is.
   */
  private async decide(tx: Tx, shipment: Shipment) {
    const merchant_id = shipment.merchant_id;
    const account = await tx.carrierAccount.findFirst({
      where: { id: shipment.carrier_account_id, merchant_id },
      select: { environment: true },
    });
    const environment = account?.environment ?? '';
    if (!environment || !this.gateway.supportsCancel(shipment.carrier_code))
      return { environment, refusal: 'CARRIER_UNSUPPORTED' as FailureCode };
    const decision = await this.registry.check(tx, {
      merchant_id,
      account_id: shipment.carrier_account_id,
      capability: 'CANCEL',
    });
    return { environment, refusal: decision.allowed ? null : REFUSAL[decision.outcome] };
  }

  private send(request: CarrierCancelRequest, signal: AbortSignal): Promise<CancelOutcome> {
    if (signal.aborted) return Promise.resolve(UNKNOWN);
    if (!this.gateway.supportsCancel(request.carrier_code))
      return Promise.resolve({ kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' });
    return settle(() => this.gateway.cancel(request, signal), normalizeCancel, UNKNOWN);
  }

  /**
   * D6: never a blind resend. The carrier's state decides: cancelled there confirms the cancel,
   * still live there proves the earlier call did not apply (so one cancel is sent, unless `blocked`:
   * the shipment is past pickup or the capability is no longer allowed), anything else stays
   * OUTCOME_UNKNOWN.
   */
  private async reconcile(
    request: CarrierCancelRequest,
    blocked: CancelOutcome | null,
    signal: AbortSignal
  ): Promise<CancelOutcome> {
    if (!request.environment || !this.gateway.supportsLookup(request.carrier_code)) return UNKNOWN;
    const state = await settle(
      () => this.gateway.lookup(request, signal),
      normalizeState,
      normalizeState(null)
    );
    if (state.kind === 'CANCELLED') return { kind: 'SUCCEEDED' };
    if (state.kind === 'ACTIVE') return blocked ?? this.send(request, signal);
    return UNKNOWN;
  }
}
