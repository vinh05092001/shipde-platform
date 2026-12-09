import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, type ShipmentCancelRequest } from '@prisma/client';
import {
  denyCarrierAction,
  permitsCarrierAction,
} from '../carrier-accounts/carrier-action-ceiling';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { CapabilityRefusal } from '../carrier-capabilities/capability-check';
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
  OPEN_STATUSES,
  cancelInput,
  cancelKey,
  requestHash,
  type CancelInput,
} from './cancel-input';
import { authorizeCancel, lockForCancel } from './cancel-access';
import { locked } from './cancel-lock';
import {
  MAX_ATTEMPTS,
  STALE_PENDING_MS,
  assertCancellable,
  audit,
  carrierTarget as target,
  type LockedShipment,
  conflict,
  recordOutcome,
  requestView,
} from './cancel-store';

type Tx = Prisma.TransactionClient;
type Shipment = LockedShipment;
type Live = Exclude<Plan, { kind: 'DONE' | 'OBSERVE_ONLY' }>;
type Account = { environment: string; permission_profile: string | null };
type Plan =
  | { kind: 'DONE'; id: string }
  | { kind: 'OBSERVE_ONLY'; id: string; account_id: string; permission_profile: string | null }
  | {
      kind: 'SEND' | 'RECONCILE';
      id: string;
      request: ShipmentCancelRequest;
      target: CarrierCancelRequest;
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
 * FEAT-SHP-06 A1: a confirmed cancel of one shipment (D1). Four steps, one transaction at a time and
 * none held open across the carrier call: (1) the scope decision in its own repeatable-read
 * snapshot; (2) one READ COMMITTED transaction locks the actor and the shipment, checks state and
 * capability and claims the request; (3) the carrier phase, aborted at its limit; (4) a last one
 * records its outcome under the lock when it settles. The caller waits at most the deadline;
 * until the outcome is recorded the request stays PENDING, so nothing is sent for it again. A crash
 * leaves a PENDING request that a same-key retry reconciles against the carrier's state, never
 * sending the cancel again (D6).
 */
@Injectable()
export class ShipmentCancelService {
  private readonly logger = new Logger(ShipmentCancelService.name);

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
    // FEAT-CAR-03 D-CMD3: nothing was claimed or sent; the refusal is audited after planning ended.
    if (plan.kind === 'OBSERVE_ONLY')
      return denyCarrierAction(this.db, {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        entity_type: 'Shipment',
        entity_id: plan.id,
        carrier_account_id: plan.account_id,
        command: 'CANCEL',
        permission_profile: plan.permission_profile,
        correlation_id: cid,
      });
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
   * afterwards is applied to the shipment and the open request (any attempt); its handler is attached
   * before the OUTCOME_UNKNOWN write, so a failed write cannot drop it.
   */
  private async dispatch(actor: ActorContext, plan: Live, cid: string): Promise<void> {
    const abort = new AbortController();
    const record = (outcome: CancelOutcome) =>
      locked(this.db, (tx) => recordOutcome(tx, actor, plan.request, outcome, cid));
    const phase = Promise.resolve()
      .then(() =>
        plan.kind === 'SEND'
          ? this.send(plan.target, abort.signal)
          : this.reconcile(plan.target, abort.signal)
      )
      .catch(() => UNKNOWN);
    const outcome = await within(phase, CARRIER_CALL_LIMIT_MS);
    abort.abort();
    if (outcome !== EXPIRED) return record(outcome);
    phase
      .then((late) => (late.kind === 'SUCCEEDED' ? record(late) : undefined))
      .catch((error: unknown) => this.lost('late confirmation', plan, error));
    await record(UNKNOWN).catch((error: unknown) => this.lost('OUTCOME_UNKNOWN', plan, error));
  }

  /** A failed write leaves the row PENDING; a same-key retry after 60 s reconciles it (D6). */
  private lost(what: string, plan: Live, error: unknown) {
    const name = error instanceof Error ? error.name : 'unknown';
    this.logger.warn(`cancel request ${plan.id}: recording ${what} failed (${name})`);
  }

  /**
   * Step 1 (authorisation) commits before step 2 (planning) opens; they never nest. A concurrent
   * first use of the key on another shipment surfaces as P2002: planning runs once more.
   */
  private async begin(
    actor: ActorContext,
    id: string,
    key: string,
    input: CancelInput,
    cid: string
  ): Promise<Plan> {
    const shipment_id = await authorizeCancel(this.db, this.rbac, actor, id);
    for (let attempt = 1; ; attempt++) {
      try {
        return await locked(this.db, (tx) => this.plan(tx, actor, shipment_id, key, input, cid));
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
    // D4: one cancel step per shipment at a time; everything below is read under the row lock.
    const shipment = await lockForCancel(this.rbac, tx, actor, id);
    const merchant_id = actor.merchantId;
    const request_hash = requestHash(shipment.id, input);
    const prior = await tx.shipmentCancelRequest.findFirst({
      where: { merchant_id, idempotency_key: key },
    });
    if (prior) return this.replay(tx, actor, shipment, prior, request_hash, cid);
    const open = await tx.shipmentCancelRequest.findFirst({
      where: {
        merchant_id,
        shipment_id: shipment.id,
        OR: [
          { status: { in: OPEN_STATUSES } },
          // A manual handoff after a read-back still has an unresolved earlier cancel.
          { status: 'MANUAL_REQUIRED', attempt: { gt: 1 } },
        ],
      },
      select: { id: true },
    });
    if (open) throw inProgress('RELOAD_SHIPMENT');
    // D7: the stored status and the status tracking shows must both still allow a cancel; read in
    // this transaction after the lock, so an event committed before the lock was granted counts.
    await assertCancellable(tx, merchant_id, shipment.id, shipment.current_status);
    // FEAT-CAR-03 D-CMD2: the shop's profile ceiling decides before the request, capability or call.
    const account = await this.account(tx, shipment);
    if (!permitsCarrierAction(account.permission_profile))
      return {
        kind: 'OBSERVE_ONLY',
        id: shipment.id,
        account_id: shipment.carrier_account_id,
        permission_profile: account.permission_profile,
      };
    const { environment, refusal } = await this.decide(tx, shipment, account.environment);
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
      target: await target(tx, shipment, environment, request),
    };
  }

  /**
   * D4/D6: the key names one command. Another body is IDEMPOTENCY_CONFLICT; a settled request is
   * returned as recorded; an unknown outcome (or a PENDING one whose process died) is claimed for one
   * reconciliation (a carrier state read, never a resend); a live PENDING one is still in flight.
   * The attempt saturates at the CHECK bound; a retry there still reads the carrier (AC-SHP-06-04).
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
    if (prior.status !== 'OUTCOME_UNKNOWN' && !stale) return { kind: 'DONE', id: prior.id };
    const attempt = Math.min(prior.attempt + 1, MAX_ATTEMPTS);
    const claimed = await tx.shipmentCancelRequest.updateMany({
      where: { id: prior.id, status: prior.status, attempt: prior.attempt },
      data: { status: 'PENDING', attempt, updated_at: new Date() },
    });
    if (claimed.count !== 1) throw inProgress('RETRY_SAME_KEY_LATER');
    const request = { ...prior, status: 'PENDING', attempt };
    await audit(tx, actor, 'SHIPMENT_CANCEL_RECONCILE', request, cid);
    // Reconciliation only reads the carrier's state (it never resends), so no capability gates it.
    const { environment } = await this.account(tx, shipment);
    const reconcile = await target(tx, shipment, environment, request);
    return { kind: 'RECONCILE', id: prior.id, request, target: reconcile };
  }

  private async account(tx: Tx, shipment: Shipment): Promise<Account> {
    const account = await tx.carrierAccount.findFirst({
      where: { id: shipment.carrier_account_id, merchant_id: shipment.merchant_id },
      select: { environment: true, permission_profile: true },
    });
    return {
      environment: account?.environment ?? '',
      permission_profile: account?.permission_profile ?? null,
    };
  }

  /**
   * D5: the carrier capability decides before any call. No environment on the account, no wired
   * adapter, or a refused or unverified CANCEL capability is the safe fallback: the request is
   * recorded MANUAL_REQUIRED and the shipment is left as it is.
   */
  private async decide(tx: Tx, shipment: Shipment, environment: string) {
    const merchant_id = shipment.merchant_id;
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
   * D6: reconciliation never sends the cancel again. A cancel of this request may have reached the
   * carrier, and CARRIER-ADAPTER permits a new attempt only after a known-safe rejection or a
   * verified not-found; a waybill still live now does not prove the earlier command failed (it may
   * yet apply). A permanent lookup refusal needs manual reconciliation. An inconclusive read
   * stays OUTCOME_UNKNOWN until the carrier confirms the cancel.
   */
  private async reconcile(
    request: CarrierCancelRequest,
    signal: AbortSignal
  ): Promise<CancelOutcome> {
    if (!request.environment || !this.gateway.supportsLookup(request.carrier_code))
      // FEAT-CAR-11 review 2f46: for every carrier, a lookup that can no longer be made hands the
      // cancel to a person instead of returning OUTCOME_UNKNOWN on every replay.
      return { kind: 'LOOKUP_UNSUPPORTED' };
    const state = await settle(
      () => this.gateway.lookup(request, signal),
      normalizeState,
      normalizeState(null)
    );
    if (state.kind === 'UNSUPPORTED') return { kind: 'LOOKUP_UNSUPPORTED' };
    return state.kind === 'CANCELLED' ? { kind: 'SUCCEEDED' } : UNKNOWN;
  }
}
