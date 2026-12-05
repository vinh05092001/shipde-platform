import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { CapabilityDecision } from '../carrier-capabilities/capability-check';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorizeRedelivery, conflict, versionExhausted, writableCase } from './redelivery-case';
import { MAX_VERSION, caseId, keyHash, redeliveryInput, requestHash } from './redelivery-input';
import { OPEN_STATUSES, choosePath, refusal, type Refusal } from './redelivery-rules';
import { REQUEST_FIELDS, view, type CaseNow } from './redelivery-view';

type Tx = Prisma.TransactionClient;
type Keyed = { idempotency_key_hash: string; request_hash: string };

const REFUSALS: Record<Refusal['code'], string> = {
  REDELIVERY_NOT_APPLICABLE: 'Ca ngoại lệ này không thể yêu cầu giao lại',
  CASE_CLOSED: 'Ca ngoại lệ đã kết thúc',
  REDELIVERY_ALREADY_OPEN: 'Ca ngoại lệ đã có yêu cầu giao lại đang mở',
  VERSION_CONFLICT: 'Ca ngoại lệ đã được người khác cập nhật',
};

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class RedeliveryService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly capabilities: CapabilityRegistry
  ) {}

  /**
   * Records one confirmed redelivery request (D1-D7), or replays the one this key already names.
   * A concurrent request that committed first surfaces as a unique violation: the decision runs
   * once more, so the new snapshot replays it or reports the open request.
   */
  async request(actor: ActorContext, rawId: unknown, body: unknown, key: unknown, cid: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        const { status, data } = await inScopeSnapshot(this.db, (tx) =>
          this.decide(tx, actor, rawId, body, key)
        );
        return { status, body: { data, meta: { correlation_id: cid } } };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2) conflict('REDELIVERY_ALREADY_OPEN', REFUSALS.REDELIVERY_ALREADY_OPEN);
      }
    }
  }

  private async decide(tx: Tx, actor: ActorContext, rawId: unknown, body: unknown, key: unknown) {
    const auth = await authorizeRedelivery(tx, this.rbac, actor);
    const { actorSnapshot, merchant_id } = auth;
    const id = caseId(rawId);
    const keyed: Keyed = { idempotency_key_hash: keyHash(key), request_hash: '' };
    const input = redeliveryInput(body);
    const row = await writableCase(tx, auth, id);
    keyed.request_hash = requestHash(row.id, input);
    const prior = await tx.exceptionRedeliveryRequest.findFirst({
      where: { merchant_id, case_id: row.id, idempotency_key_hash: keyed.idempotency_key_hash },
      select: { ...REQUEST_FIELDS, request_hash: true },
    });
    if (prior && prior.request_hash !== keyed.request_hash)
      throw new CanonicalApiException(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho một yêu cầu khác',
        false,
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    if (prior) return { status: 200, data: view(prior, row, true) };
    const open = await tx.exceptionRedeliveryRequest.findFirst({
      where: { merchant_id, case_id: row.id, status: { in: [...OPEN_STATUSES] } },
      select: { id: true },
    });
    const facts = { ...row, shipment_status: row.shipment.current_status };
    const refused = refusal(facts, input.version, open !== null);
    if (refused)
      conflict(refused.code, REFUSALS[refused.code], {
        ...(refused.code === 'VERSION_CONFLICT' && { current_version: refused.current_version }),
        ...(refused.code === 'REDELIVERY_ALREADY_OPEN' && open && { request_id: open.id }),
      });
    const carrier_account_id = row.shipment.carrier_account_id;
    const chosen = choosePath(await this.capability(tx, merchant_id, carrier_account_id));
    // D9: exception_cases.version is a PostgreSQL integer; a case at its maximum cannot take the
    // carrier command's version + 1, so it is refused before any write (never an overflow 503).
    if (chosen.path === 'CARRIER_COMMAND' && row.version >= MAX_VERSION) versionExhausted();
    const created = await tx.exceptionRedeliveryRequest.create({
      data: {
        merchant_id,
        case_id: row.id,
        shipment_id: row.shipment.id,
        carrier_account_id,
        ...keyed,
        path: chosen.path,
        status: chosen.status,
        capability_outcome: chosen.outcome,
        requested_by: actorSnapshot.userId,
      },
      select: REQUEST_FIELDS,
    });
    let after: CaseNow = { status: row.status, version: row.version };
    if (chosen.path === 'CARRIER_COMMAND') {
      const changed = await tx.exceptionCase.updateMany({
        where: { id: row.id, merchant_id, version: row.version },
        data: { status: 'REATTEMPT_REQUESTED', version: { increment: 1 } },
      });
      // Unreachable under RepeatableRead (a concurrent write aborts the snapshot), kept fail-closed.
      if (changed.count !== 1) conflict('VERSION_CONFLICT', REFUSALS.VERSION_CONFLICT);
      after = { status: 'REATTEMPT_REQUESTED', version: row.version + 1 };
    }
    // Audit holds ids, path, states and versions only: no key, free text or client correlation id.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actorSnapshot.userId,
        actor: actorSnapshot.userId,
        action: 'EXCEPTION_REDELIVERY_REQUEST',
        entity_type: 'ExceptionRedeliveryRequest',
        entity_id: created.id,
        old_value: { case_id: row.id, case_status: row.status, case_version: row.version },
        new_value: {
          case_id: row.id,
          path: created.path,
          status: created.status,
          capability_outcome: created.capability_outcome,
          case_status: after.status,
          case_version: after.version,
        },
      },
    });
    return { status: 201, data: view(created, after, false) };
  }

  /**
   * D5: the REDELIVERY capability of the shipment's carrier account, read in this snapshot. An
   * account of another shop or without an environment cannot take a carrier command: UNSUPPORTED.
   */
  private async capability(tx: Tx, merchant_id: string, account_id: string) {
    const account = await tx.carrierAccount.findFirst({
      where: { id: account_id, merchant_id, environment: { not: null } },
      select: { id: true },
    });
    if (!account) return { allowed: false, outcome: 'UNSUPPORTED' } as CapabilityDecision;
    return this.capabilities.check(tx, { merchant_id, account_id, capability: 'REDELIVERY' });
  }
}
