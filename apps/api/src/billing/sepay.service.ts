import { Inject, Injectable } from '@nestjs/common';
import type { BillingBankTransaction } from '@prisma/client';
import { liveOperator, type Operator } from '../auth/shop-entitlements.service';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import {
  bankTransactionTime,
  extractCode,
  periodAfterPayment,
  receivingAccount,
  transferDecision,
} from './renewal-rules';
import { redactSensitiveData, resolveBillingRenewalEnabled } from '@shipde/config';
import {
  checkingSince,
  conflict,
  invalid,
  lockShop,
  missing,
  OPEN_STATUSES,
  type Tx,
} from './renewal.service';

type Payload = Record<string, unknown>;
/** D21: a closed checkout's deadline, 30 days back: beyond any settlement grace window (max 9999 min). */
export const closedDeadline = (now: Date) => new Date(+now - 30 * 86400000);
/** D20: intent statuses a platform admin may settle by manual match. */
const MATCHABLE: readonly string[] = ['PENDING', 'EXPIRED', 'REVIEW', 'MISMATCH'];
const HELD: readonly string[] = ['REVIEW', 'MISMATCH'];
// An extra receipt may be refunded without undoing a term already purchased by another receipt.
const REFUNDABLE = [...HELD, 'PAID'];
const refundMfaMessage = 'Ghi nhận hoàn tiền cần xác thực hai yếu tố trong 30 phút gần nhất';
// SePay waits up to 30 s for its 200. A webhook burst queues behind one shop lock.
const TX = { maxWait: 10_000, timeout: 15_000 } as const;
const REFUND_TX = { ...TX, isolationLevel: 'ReadCommitted' } as const;
const shortText = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
function optionalText(value: unknown, max: number) {
  if (value == null) return null;
  return shortText(value, max) ? String(value) : invalid();
}

async function lockReceipt(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT sepay_id FROM billing_bank_transactions WHERE sepay_id=${id} FOR UPDATE`;
}

async function lockIntent(tx: Tx, target: { id: string; merchant_id: string }) {
  await tx.$queryRaw`SELECT id FROM billing_payment_intents WHERE id=${target.id}::uuid AND merchant_id=${target.merchant_id}::uuid FOR UPDATE`;
}

function refundText(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max) return invalid();
  const text = value.trim();
  if (
    !text ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
    redactSensitiveData(text) !== text
  )
    return invalid();
  return text;
}

function readRefundCommand(body: Payload | null) {
  if (!body || Object.keys(body).length !== 2) return invalid();
  return {
    evidence_reference: refundText(body.evidence_reference, 128),
    reason: refundText(body.reason, 240),
  };
}

@Injectable()
export class SepayService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async receive(body: Payload | null) {
    if (body?.transferType === 'out') return;
    if (body?.transferType !== 'in') return invalid();
    if (
      !Number.isSafeInteger(body.id) ||
      Number(body.id) < 1 ||
      !Number.isSafeInteger(body.transferAmount) ||
      Number(body.transferAmount) < 1 ||
      typeof body.accountNumber !== 'string' ||
      !shortText(body.content, 4096)
    )
      return invalid();
    // A SePay integration can observe several accounts. Only the designated receiving account is ours.
    // D17: storing a receipt needs only that account (and the webhook key), not the QR display settings.
    if (body.accountNumber !== receivingAccount()) return;
    const content = String(body.content);
    // D9: the deadline is judged on the bank's own time. A missing, invalid or implausibly future
    // value falls back to the receive time, and the fallback is recorded on the receipt.
    const now = new Date();
    const transaction_date = bankTransactionTime(body.transactionDate, now);
    const data = {
      sepay_id: String(body.id),
      amount_vnd: BigInt(Number(body.transferAmount)),
      content,
      reference: optionalText(body.referenceCode, 256),
      code: extractCode(optionalText(body.code, 128), content),
      received_at: now,
      transaction_date,
      transaction_date_fallback: !transaction_date,
    };
    await this.db.$transaction(async (tx) => {
      const inserted = await tx.billingBankTransaction.createMany({ data, skipDuplicates: true });
      if (!inserted.count || !data.code) return;
      const target = await tx.paymentIntent.findUnique({
        where: { payment_code: data.code },
        select: { id: true, merchant_id: true },
      });
      // D20: a receipt for a known intent is always linked to it. It settles automatically only as
      // an exact, on-time payment of the shop's open intent while renewal is enabled.
      if (target) await this.apply(tx, data, target, undefined, !resolveBillingRenewalEnabled());
    }, TX);
  }

  unmatched(page: unknown) {
    if (page !== undefined && (typeof page !== 'string' || !/^[1-9]\d{0,4}$/.test(page)))
      return invalid();
    return this.db.billingBankTransaction
      .findMany({
        where: { settled: false, refunded_at: null },
        select: {
          sepay_id: true,
          amount_vnd: true,
          content: true,
          code: true,
          reference: true,
          received_at: true,
          transaction_date: true,
          transaction_date_fallback: true,
          intent_id: true,
          settled: true,
          intent: { select: { status: true } },
        },
        orderBy: [{ received_at: 'desc' }, { sepay_id: 'desc' }],
        take: 50,
        skip: (Number(page ?? 1) - 1) * 50,
      })
      .then((rows) =>
        rows.map(({ intent, ...r }) => ({
          ...r,
          amount_vnd: Number(r.amount_vnd),
          refund_eligible: intent !== null && REFUNDABLE.includes(intent.status),
        }))
      );
  }

  manual(id: string, body: Payload | null, actor: Operator) {
    if (
      !/^\d{1,16}$/.test(id) ||
      typeof body?.intent_id !== 'string' ||
      !isUuid(body.intent_id) ||
      typeof body.reason !== 'string' ||
      !body.reason.trim() ||
      body.reason.length > 240 ||
      Object.keys(body).length !== 2
    )
      return invalid();
    const reason = body.reason.trim(),
      intentId = body.intent_id;
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=${actor.sessionId}::uuid AND u.id=${actor.userId}::uuid FOR SHARE OF s,u`;
      await liveOperator(tx, actor);
      await lockReceipt(tx, id);
      const row = await tx.billingBankTransaction.findUnique({ where: { sepay_id: id } });
      if (!row) return missing();
      // D20: a receipt that already bought a term is never matched again.
      if (row.settled || row.refunded_at) return conflict();
      const target = await tx.paymentIntent.findUnique({
        where: { id: intentId },
        select: { id: true, merchant_id: true },
      });
      if (!target) return missing();
      // D20: a linked receipt resolves only the intent it is linked to, so its shop is never left
      // holding a REVIEW intent whose money was moved elsewhere. An unlinked one may match any shop.
      if (row.intent_id && row.intent_id !== target.id) return conflict();
      await this.apply(tx, row, target, { user: actor.userId, reason });
    }, TX);
  }

  refundOutsideSystem(id: string, body: Payload | null, actor: Operator) {
    if (!/^[1-9]\d{0,15}$/.test(id)) return invalid();
    const { evidence_reference, reason } = readRefundCommand(body);
    return this.db.$transaction(async (tx) => {
      await liveOperator(tx, actor, true, refundMfaMessage);
      await tx.$queryRaw`SELECT s.id FROM device_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=${actor.sessionId}::uuid AND u.id=${actor.userId}::uuid FOR SHARE OF s,u`;
      await lockReceipt(tx, id);
      const row = await tx.billingBankTransaction.findUnique({ where: { sepay_id: id } });
      if (!row) return missing();
      if (row.settled || !row.intent_id) return conflict();
      const target = await tx.paymentIntent.findUnique({
        where: { id: row.intent_id },
        select: { id: true, merchant_id: true },
      });
      if (!target) return conflict();

      // Match, webhook and checkout creation use the same shop serialization point.
      // Keep the lock order used by manual match: receipt -> shop -> intent.
      await lockShop(tx, target.merchant_id);
      await lockIntent(tx, target);
      await liveOperator(tx, actor, true, refundMfaMessage);
      if (row.refunded_at) {
        if (row.refund_evidence_reference === evidence_reference && row.refund_reason === reason)
          return;
        return conflict();
      }
      const intent = await tx.paymentIntent.findFirstOrThrow({ where: target });
      if (!REFUNDABLE.includes(intent.status)) return conflict();

      const refunded_at = new Date();
      await tx.billingBankTransaction.update({
        where: { sepay_id: id },
        data: {
          refunded_at,
          refund_evidence_reference: evidence_reference,
          refund_reason: reason,
        },
      });
      const stillHeld = HELD.includes(intent.status)
        ? await tx.billingBankTransaction.findFirst({
            where: { intent_id: target.id, settled: false, refunded_at: null },
            select: { sepay_id: true },
          })
        : null;
      const status = HELD.includes(intent.status) && !stillHeld ? 'REFUNDED' : intent.status;
      if (status !== intent.status)
        await tx.paymentIntent.update({ where: target, data: { status } });

      await tx.auditLog.create({
        data: {
          merchant_id: target.merchant_id,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'PAYMENT_REFUNDED_OUTSIDE_SYSTEM',
          entity_type: 'PaymentIntent',
          entity_id: target.id,
          reason,
          old_value: { intent_status: intent.status },
          new_value: {
            sepay_id: row.sepay_id,
            amount_vnd: row.amount_vnd.toString(),
            evidence_reference,
            refunded_at: refunded_at.toISOString(),
            intent_status: status,
          },
        },
      });
    }, REFUND_TX);
  }

  private async apply(
    tx: Tx,
    receipt: Pick<
      BillingBankTransaction,
      'sepay_id' | 'amount_vnd' | 'received_at' | 'transaction_date'
    >,
    target: { id: string; merchant_id: string },
    manual?: { user: string; reason: string },
    closed = false
  ) {
    // Serialize ALL receipts for this shop, including concurrent first-ever subscriptions.
    await lockShop(tx, target.merchant_id);
    await lockIntent(tx, target);
    const intent = await tx.paymentIntent.findFirstOrThrow({
      where: target,
      include: { price: true },
    });
    const now = new Date();
    if (manual) {
      // D20: re-read the receipt under the shop lock; the intent was re-read above.
      const fresh = await tx.billingBankTransaction.findUniqueOrThrow({
        where: { sepay_id: receipt.sepay_id },
      });
      if (fresh.settled || fresh.refunded_at || (fresh.intent_id && fresh.intent_id !== intent.id))
        return conflict();
    }
    // Only receipts whose transferType was exactly 'in' are ever stored (receive), so 'in' holds.
    const exact = transferDecision('in', Number(receipt.amount_vnd), intent.amount_vnd) === 'PAID';
    // D9: the deadline is judged on the bank transaction time (receive time only as a fallback).
    const paidAt = receipt.transaction_date ?? receipt.received_at;
    // D20: settle automatically only an exact, on-time payment of an open intent (PENDING, or
    // EXPIRED inside the grace window) while renewal is enabled. Everything else is linked and held.
    const open = OPEN_STATUSES.includes(intent.status) && intent.expires_at > checkingSince(now);
    let held: string | null = null;
    if (manual) {
      if (!MATCHABLE.includes(intent.status) || !exact) return conflict();
    } else
      held = !open
        ? 'NOT_OPEN'
        : !exact
          ? 'WRONG_AMOUNT'
          : intent.expires_at <= paidAt
            ? 'LATE'
            : closed
              ? 'RENEWAL_CLOSED'
              : null;
    const paid = !held;
    await tx.billingBankTransaction.update({
      where: { sepay_id: receipt.sepay_id },
      data: { intent_id: intent.id, settled: paid },
    });

    const merchant_id = intent.merchant_id;
    const audit = {
      merchant_id,
      user_id: manual?.user,
      actor: manual?.user ?? 'SEPAY',
      entity_type: 'PaymentIntent',
      entity_id: intent.id,
    };
    await tx.auditLog.create({
      data: {
        ...audit,
        action: paid ? 'PAYMENT_RECEIVED' : 'PAYMENT_MISMATCH',
        new_value: {
          sepay_id: receipt.sepay_id,
          amount_vnd: Number(receipt.amount_vnd),
          transaction_date: receipt.transaction_date?.toISOString() ?? null,
          ...(held && { reason: held, intent_status: intent.status }),
        },
      },
    });
    if (!paid) {
      // A PAID intent keeps its term; the extra receipt stays in the platform queue for a refund.
      if (intent.status !== 'PAID')
        await tx.paymentIntent.update({ where: target, data: { status: 'REVIEW' } });
      return;
    }
    if (manual)
      await tx.auditLog.create({
        data: {
          ...audit,
          action: 'PAYMENT_MANUALLY_MATCHED',
          reason: manual.reason,
          new_value: { sepay_id: receipt.sepay_id },
        },
      });
    const current = await tx.shopSubscription.findUnique({ where: { merchant_id } });
    const period = periodAfterPayment(now, current?.period_end ?? null, intent.price.term_months);
    await tx.paymentIntent.update({
      where: target,
      data: { status: 'PAID', paid_at: now, ...period },
    });
    // D21/D22: a granted term closes every other unsettled checkout of the shop (PENDING or EXPIRED,
    // with no grace cutoff, so a stale PENDING row the sweep has not reached is closed too) in this
    // transaction, under the same shop lock. Each becomes EXPIRED with its deadline 30 days back, so
    // its bank details disappear at once and a later receipt for it is held for review (D20).
    // Rows already that far back are skipped: no grace window (max 9999 minutes) reaches them.
    const closing = (
      await tx.paymentIntent.findMany({
        where: {
          merchant_id: intent.merchant_id,
          id: { not: intent.id },
          status: { in: [...OPEN_STATUSES] },
          expires_at: { gt: closedDeadline(now) },
        },
        select: { id: true },
      })
    ).map((r) => r.id);
    if (closing.length)
      await tx.paymentIntent.updateMany({
        where: { id: { in: closing }, status: { in: [...OPEN_STATUSES] } },
        data: { status: 'EXPIRED', expires_at: closedDeadline(now) },
      });
    const data = { ...period, plan_id: intent.price.plan_id, status: 'ACTIVE' };
    await tx.shopSubscription.upsert({
      where: { merchant_id },
      create: { merchant_id, ...data },
      update: data,
    });
    await tx.auditLog.create({
      data: {
        ...audit,
        action: 'SUBSCRIPTION_RENEWED',
        entity_type: 'ShopSubscription',
        entity_id: merchant_id,
        new_value: {
          intent_id: intent.id,
          plan_id: data.plan_id,
          period_start: period.period_start.toISOString(),
          period_end: period.period_end.toISOString(),
          ...(closing.length > 0 && { closed_intent_ids: closing }),
        },
      },
    });
  }
}
