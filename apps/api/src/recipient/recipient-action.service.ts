import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type {
  CapabilityDecision,
  CapabilityRefusal,
} from '../carrier-capabilities/capability-check';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import {
  ACTION_CAPABILITY,
  ACTIONABLE_STATUSES,
  actionView,
  assertDeliveryWindow,
  commandFingerprint,
  idempotencyKeyHash,
  MAX_ACTIONS_PER_LINK,
  parseCommand,
  type RecipientActionCommand,
} from './recipient-action-input';
import { isTokenShape, tokenHash } from './recipient-view';

const ACTION_SELECT = {
  id: true,
  type: true,
  status: true,
  delivery_date: true,
  created_at: true,
} as const;

type LockedLink = {
  id: string;
  merchant_id: string;
  shipment_id: string;
  revoked_at: Date | null;
  expires_at: Date;
};

type Request = {
  key_hash: string;
  fingerprint: string;
  command: RecipientActionCommand;
  correlationId: string;
};

export type RecordedAction = { replayed: boolean; data: ReturnType<typeof actionView> };

function notFound(): never {
  throw new CanonicalApiException(
    HttpStatus.NOT_FOUND,
    'RESOURCE_NOT_FOUND',
    'Liên kết theo dõi không hợp lệ hoặc đã hết hạn'
  );
}

function conflict(code: string, message: string, retryable = false): never {
  throw new CanonicalApiException(HttpStatus.CONFLICT, code, message, retryable);
}

/** D3: the CARRIER-ADAPTER normalized outcome is the error code; only a temporary one is retryable. */
function refused(outcome: CapabilityRefusal): never {
  if (outcome === 'TEMPORARILY_UNAVAILABLE')
    throw new CanonicalApiException(
      503,
      outcome,
      'Hãng vận chuyển tạm thời chưa nhận yêu cầu này',
      true
    );
  throw new CanonicalApiException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    outcome,
    'Hãng vận chuyển chưa hỗ trợ yêu cầu này cho đơn hàng'
  );
}

/** Audit rows keep a correlation id only in the server's UUID form (a client id may hold PII). */
function auditCorrelation(id: string) {
  return isUuid(id) ? { correlation_id: id.toLowerCase() } : {};
}

/**
 * FEAT-RECIP-02 A1: the holder of a live recipient link records a reschedule or delivery
 * instructions, only when the carrier capability allows it. No carrier call in A1 (D1).
 */
@Injectable()
export class RecipientActionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CapabilityRegistry) private readonly capabilities: CapabilityRegistry
  ) {}

  /** The request is validated before any database read; every bad link is the same 404 (D7). */
  async submit(token: unknown, key: unknown, body: unknown, correlationId: string) {
    const command = parseCommand(body);
    const key_hash = idempotencyKeyHash(key);
    if (!isTokenShape(token)) return notFound();
    const request = { key_hash, fingerprint: commandFingerprint(command), command, correlationId };
    try {
      // D6: READ COMMITTED, so after waiting on the link lock every statement sees the rows the
      // previous holder of that lock committed (its action, its count).
      return await this.db.$transaction((tx) => this.record(tx, tokenHash(token), request), {
        isolationLevel: 'ReadCommitted',
      });
    } catch (err) {
      // The link lock serializes one link's requests, so a unique-key race is not expected; if one
      // happens the client retries with the same key and gets the stored answer.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        conflict('IDEMPOTENCY_IN_PROGRESS', 'Yêu cầu đang được xử lý, vui lòng thử lại', true);
      throw err;
    }
  }

  private async record(
    tx: Prisma.TransactionClient,
    token_hash: string,
    req: Request
  ): Promise<RecordedAction> {
    // The link row is locked first: one link's actions are decided one at a time.
    const [link] = await tx.$queryRaw<LockedLink[]>`
      SELECT id, merchant_id, shipment_id, revoked_at, expires_at
      FROM recipient_tracking_links WHERE token_hash = ${token_hash} FOR UPDATE`;
    if (!link) return notFound();
    // Liveness is judged on the clock read after the lock: now() is the transaction start, so a link
    // that expired while this request waited for the lock would still look live (D7).
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    if (link.revoked_at !== null || link.expires_at.getTime() <= now.getTime()) return notFound();
    const merchant_id = link.merchant_id;
    const existing = await tx.recipientAction.findFirst({
      where: { merchant_id, link_id: link.id, key_hash: req.key_hash },
      select: { ...ACTION_SELECT, fingerprint: true },
    });
    if (existing) {
      if (existing.fingerprint !== req.fingerprint)
        conflict('IDEMPOTENCY_CONFLICT', 'Idempotency-Key đã được dùng cho yêu cầu khác');
      return { replayed: true, data: actionView(existing) };
    }
    const shipment = await tx.shipment.findFirst({
      where: { id: link.shipment_id, merchant_id },
      select: { current_status: true, carrier_account_id: true },
    });
    if (!shipment) return notFound();
    if (!ACTIONABLE_STATUSES.includes(shipment.current_status))
      conflict('SHIPMENT_NOT_ACTIONABLE', 'Đơn hàng không còn nhận yêu cầu thay đổi giao hàng');
    const { command } = req;
    if (command.type === 'RESCHEDULE') assertDeliveryWindow(command.delivery_date, now);
    const used = await tx.recipientAction.count({ where: { merchant_id, link_id: link.id } });
    if (used >= MAX_ACTIONS_PER_LINK)
      conflict('ACTION_LIMIT_REACHED', 'Liên kết này đã gửi đủ số yêu cầu cho phép');
    const decision = await this.allowed(tx, merchant_id, shipment.carrier_account_id, command);
    if (!decision.allowed) return refused(decision.outcome);
    const action = await tx.recipientAction.create({
      data: {
        merchant_id,
        shipment_id: link.shipment_id,
        link_id: link.id,
        type: command.type,
        status: 'RECORDED',
        delivery_date:
          command.type === 'RESCHEDULE' ? new Date(`${command.delivery_date}T00:00:00Z`) : null,
        instructions: command.type === 'DELIVERY_INSTRUCTIONS' ? command.instructions : null,
        key_hash: req.key_hash,
        fingerprint: req.fingerprint,
      },
      select: ACTION_SELECT,
    });
    const data = actionView(action);
    // D8: same transaction; never the token, its hash, the key or the instructions text.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: null,
        actor: 'RECIPIENT',
        action: 'RECIPIENT_ACTION_RECORDED',
        entity_type: 'Shipment',
        entity_id: link.shipment_id,
        new_value: {
          action_id: data.action_id,
          link_id: link.id,
          type: data.type,
          ...(data.delivery_date && { delivery_date: data.delivery_date }),
          ...auditCorrelation(req.correlationId),
        },
      },
    });
    return { replayed: false, data };
  }

  /** D3: an account without an environment cannot be checked, so the action is UNSUPPORTED. */
  private async allowed(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    account_id: string,
    command: RecipientActionCommand
  ): Promise<CapabilityDecision> {
    const account = await tx.carrierAccount.findFirst({
      where: { id: account_id, merchant_id, environment: { not: null } },
      select: { id: true },
    });
    if (!account) return { allowed: false, outcome: 'UNSUPPORTED' };
    return this.capabilities.check(tx, {
      merchant_id,
      account_id: account.id,
      capability: ACTION_CAPABILITY[command.type],
    });
  }
}
