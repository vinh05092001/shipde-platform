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
import { resolveBillingRenewalEnabled } from '@shipde/config';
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
// SePay waits up to 30 s for its 200. A webhook burst queues behind one shop lock.
const TX = { maxWait: 10_000, timeout: 15_000 } as const;
const shortText = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
function optionalText(value: unknown, max: number) {
  if (value == null) return null;
  return shortText(value, max) ? String(value) : invalid();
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
      // D16: while renewal is closed nothing is settled automatically, but a receipt for a known
      // intent is still linked to it and closes its payment instructions (held for review).
      if (target) await this.apply(tx, data, target, undefined, !resolveBillingRenewalEnabled());
    }, TX);
  }

  unmatched(page: unknown) {
    if (page !== undefined && (typeof page !== 'string' || !/^[1-9]\d{0,4}$/.test(page)))
      return invalid();
    return this.db.billingBankTransaction
      .findMany({
        where: { settled: false },
        orderBy: [{ received_at: 'desc' }, { sepay_id: 'desc' }],
        take: 50,
        skip: (Number(page ?? 1) - 1) * 50,
      })
      .then((rows) => rows.map((r) => ({ ...r, amount_vnd: Number(r.amount_vnd) })));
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
      await tx.$queryRaw`SELECT sepay_id FROM billing_bank_transactions WHERE sepay_id=${id} FOR UPDATE`;
      const row = await tx.billingBankTransaction.findUnique({ where: { sepay_id: id } });
      if (!row) return missing();
      if (row.settled) {
        if (row.intent_id === intentId) return;
        return conflict();
      }
      const target = await tx.paymentIntent.findUnique({
        where: { id: intentId },
        select: { id: true, merchant_id: true },
      });
      await this.apply(tx, row, target ?? missing(), { user: actor.userId, reason });
    }, TX);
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
    await tx.$queryRaw`SELECT id FROM billing_payment_intents WHERE id=${target.id}::uuid AND merchant_id=${target.merchant_id}::uuid FOR UPDATE`;
    const intent = await tx.paymentIntent.findFirstOrThrow({
      where: target,
      include: { price: true },
    });
    const now = new Date();
    // D9: a transfer made before the deadline pays the intent even when its webhook arrives late,
    // including after the expiry sweep has marked the intent EXPIRED. D15: an intent superseded by
    // another payment still accepts its on-time receipt, which is then held for review (D14).
    const paidAt = receipt.transaction_date ?? receipt.received_at;
    if (
      manual
        ? intent.status === 'PAID'
        : ![...OPEN_STATUSES, 'SUPERSEDED'].includes(intent.status) || intent.expires_at <= paidAt
    ) {
      if (manual) return conflict();
      return;
    }
    // Only receipts whose transferType was exactly 'in' are ever stored (receive), so 'in' holds.
    const decision = transferDecision('in', Number(receipt.amount_vnd), intent.amount_vnd);
    if (manual && decision !== 'PAID') return conflict();
    // D14: another intent of this shop was paid after this one was opened, so this exact receipt is
    // likely a second payment for the same renewal (a delayed on-time transfer, D9). It is not
    // granted another term automatically; it waits for platform review like any mismatch.
    const doublePaid =
      !manual &&
      decision === 'PAID' &&
      (await tx.paymentIntent.findFirst({
        where: {
          merchant_id: intent.merchant_id,
          status: 'PAID',
          id: { not: intent.id },
          paid_at: { gt: intent.created_at },
        },
        select: { id: true },
      }));
    // D16/D17: an exact payment that may not settle automatically is held for review (REVIEW), which
    // the page tells apart from a wrong amount (MISMATCH). Neither shows payment instructions again.
    const held =
      !manual && decision === 'PAID'
        ? doublePaid
          ? 'ANOTHER_INTENT_PAID'
          : closed
            ? 'RENEWAL_CLOSED'
            : null
        : null;
    const paid = decision === 'PAID' && !held;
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
          ...(held && { reason: held }),
          ...(doublePaid && { other_intent_id: doublePaid.id }),
        },
      },
    });
    if (!paid) {
      await tx.paymentIntent.update({
        where: target,
        data: { status: held ? 'REVIEW' : 'MISMATCH' },
      });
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
    // D15: this shop's money has arrived. Close every other open checkout of the shop (PENDING, or
    // elapsed and still CHECKING) in the same transaction so none keeps asking for a transfer. The
    // shop lock taken above serializes this with intent creation and other receipts.
    const superseded = (
      await tx.paymentIntent.findMany({
        where: {
          merchant_id,
          id: { not: intent.id },
          OR: [
            { status: 'PENDING' },
            { status: 'EXPIRED', expires_at: { gt: checkingSince(now) } },
          ],
        },
        select: { id: true },
      })
    ).map((r) => r.id);
    if (superseded.length)
      await tx.paymentIntent.updateMany({
        where: { merchant_id, id: { in: superseded }, status: { in: [...OPEN_STATUSES] } },
        data: { status: 'SUPERSEDED' },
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
          ...(superseded.length > 0 && { superseded }),
        },
      },
    });
  }
}
