import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditRun } from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { readFeeInputs, shipmentInScope } from '../expected-fees/expected-fee-inputs';
import { RUN_AUDIT_PERMISSION, VIEW_RATES_PERMISSION } from '../expected-fees/expected-fee.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { assertLiveSession, readTrackingActor } from '../tracking/tracking-actor';
import { runOf, RULE_SET, RULE_VERSION } from './audit-run-snapshot';

const DENIED = 'Bạn không có quyền chạy hoặc xem lần đối soát';
/** D7: printable ASCII, so the length the API checks is the length the database stores. */
const KEY = /^[!-~]{16,128}$/;

const RUN_SELECT = {
  id: true,
  shipment_id: true,
  run_number: true,
  previous_run_id: true,
  rule_set: true,
  rule_version: true,
  input_snapshot_hash: true,
  inputs: true,
  rules: true,
  result: true,
  created_by: true,
  created_at: true,
} as const;

type RunRow = Prisma.AuditRunGetPayload<{ select: typeof RUN_SELECT }>;
type Tx = Prisma.TransactionClient;
type Outcome = { run: RunRow; created: boolean } | null;

const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
};

/** The stored row as the contract shows it. JSON columns hold what `runOf` built (D6). */
export function auditRunView(row: RunRow): AuditRun {
  return {
    id: row.id,
    shipment_id: row.shipment_id,
    run_number: row.run_number,
    previous_run_id: row.previous_run_id,
    rule_set: row.rule_set as AuditRun['rule_set'],
    rule_version: row.rule_version as AuditRun['rule_version'],
    input_snapshot_hash: row.input_snapshot_hash,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    inputs: row.inputs as unknown as AuditRun['inputs'],
    rules: row.rules as unknown as AuditRun['rules'],
    result: row.result as unknown as AuditRun['result'],
  };
}

function runKey(key: unknown): string {
  if (typeof key === 'string' && KEY.test(key)) return key;
  const message = 'Cần khóa từ 16 đến 128 ký tự ASCII in được';
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, undefined, [
    { field: 'Idempotency-Key', code: 'INVALID', message },
  ]);
}

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * FEAT-AUD-08 A1: immutable audit runs of one shipment's expected fee (FEAT-AUD-01). A run stores
 * its inputs, rules and result once; a rerun inserts the next run linked to the latest one.
 */
@Injectable()
export class AuditRunsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D4: RepeatableRead snapshot. Two concurrent runs of one shipment both read the same latest run;
   * the unique (shipment, run_number) and previous_run_id indexes let only one insert commit, the
   * other gets a unique violation (raised regardless of snapshot) and is retried once in a fresh
   * snapshot, where it becomes the next run or replays its key. A second loss is 409, retryable.
   */
  async create(actor: ActorContext, shipmentId: string, key: unknown, correlationId: string) {
    for (let attempt = 1; ; attempt++) {
      try {
        const outcome = await inScopeSnapshot(this.db, (tx) =>
          this.createIn(tx, actor, shipmentId, key, correlationId)
        );
        if (outcome) return { run: auditRunView(outcome.run), created: outcome.created };
        break;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2)
          throw new CanonicalApiException(
            409,
            'AUDIT_RUN_CONFLICT',
            'Một lần đối soát khác vừa chạy cho vận đơn này',
            true,
            'Thử lại'
          );
      }
    }
    return this.deny(actor, 'AUDIT_RUN_CREATE_DENIED', 'Shipment', shipmentId, correlationId);
  }

  async read(actor: ActorContext, runId: string, correlationId: string) {
    const run = await inScopeSnapshot(this.db, async (tx) => {
      const { actor: live, permissions } = await readTrackingActor(
        tx,
        this.rbac,
        actor,
        RUN_AUDIT_PERMISSION,
        DENIED
      );
      if (!permissions.has(VIEW_RATES_PERMISSION)) forbidden();
      const row =
        isUuid(runId) &&
        (await tx.auditRun.findFirst({
          where: { id: runId.toLowerCase(), merchant_id: live.merchantId },
          select: RUN_SELECT,
        }));
      // The run is readable only while its shipment is in the actor's scope (order read rule).
      if (!row || !(await shipmentInScope(tx, live, permissions, row.shipment_id))) return null;
      return row;
    });
    if (run) return auditRunView(run);
    return this.deny(actor, 'AUDIT_RUN_READ_DENIED', 'AuditRun', runId, correlationId);
  }

  private async createIn(
    tx: Tx,
    sessionActor: ActorContext,
    shipmentId: string,
    rawKey: unknown,
    correlationId: string
  ): Promise<Outcome> {
    // D2: a write, so the actor, role and grants are locked; then every session rule is re-read.
    const { actorSnapshot: actor, permSet } = await this.rbac.lockAndAuthorizeActor(
      tx,
      sessionActor,
      []
    );
    await assertLiveSession(tx, sessionActor);
    if (
      actor.role === 'PLATFORM_ADMIN' ||
      !permSet.has(RUN_AUDIT_PERMISSION) ||
      !permSet.has(VIEW_RATES_PERMISSION)
    )
      forbidden();
    const merchant_id = actor.merchantId;
    // D8: a malformed id is the audited 404 whatever key it carries.
    if (!isUuid(shipmentId)) return null;
    // D7: authorization first, then the key; a key names one run of one shipment forever.
    const idempotency_key = runKey(rawKey);
    const prior = await tx.auditRun.findFirst({
      where: { merchant_id, idempotency_key },
      select: RUN_SELECT,
    });
    if (prior) {
      if (prior.shipment_id !== shipmentId.toLowerCase()) {
        // D8: the requested shipment passes the order read rule before the key conflict shows.
        if (!(await shipmentInScope(tx, actor, permSet, shipmentId))) return null;
        throw new CanonicalApiException(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Khóa đã được dùng cho một lần đối soát khác',
          false,
          'Tạo khóa mới cho lần chạy mới'
        );
      }
      const visible = await shipmentInScope(tx, actor, permSet, prior.shipment_id);
      return visible ? { run: prior, created: false } : null;
    }
    const read = await readFeeInputs(tx, actor, permSet, shipmentId);
    if (!read) return null;
    const latest = await tx.auditRun.findFirst({
      where: { merchant_id, shipment_id: read.shipment.id },
      orderBy: { run_number: 'desc' },
      select: { id: true, run_number: true },
    });
    const { inputs, rules, result, input_snapshot_hash } = runOf(read);
    const run = await tx.auditRun.create({
      data: {
        merchant_id,
        shipment_id: read.shipment.id,
        run_number: (latest?.run_number ?? 0) + 1,
        previous_run_id: latest?.id ?? null,
        rule_set: RULE_SET,
        rule_version: RULE_VERSION,
        input_snapshot_hash,
        inputs: inputs as unknown as Prisma.InputJsonObject,
        rules: rules as unknown as Prisma.InputJsonObject,
        result: result as unknown as Prisma.InputJsonObject,
        idempotency_key,
        created_by: actor.userId,
      },
      select: RUN_SELECT,
    });
    // Only ids, numbers and codes: no province, tracking code or client free text (D8).
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'AUDIT_RUN_CREATE',
        entity_type: 'AuditRun',
        entity_id: run.id,
        new_value: {
          correlation_id: auditCorrelationId(correlationId),
          shipment_id: run.shipment_id,
          run_number: run.run_number,
          previous_run_id: run.previous_run_id,
          rule_set: RULE_SET,
          rule_version: RULE_VERSION,
          input_snapshot_hash,
          status: result.status,
        },
      },
    });
    return { run, created: true };
  }

  /** Foreign, missing, out-of-scope and malformed ids are refused alike with one audit row (D8). */
  private async deny(
    actor: ActorContext,
    action: string,
    entity_type: string,
    id: string,
    correlationId: string
  ): Promise<never> {
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type,
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        new_value: { correlation_id: auditCorrelationId(correlationId) },
      },
    });
    throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy dữ liệu đối soát');
  }
}
