import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CALL_OUTCOMES, type CallOutcome } from './health-policy';

export interface CarrierCallInput {
  merchant_id: string;
  account_id: string;
  /** Adapter method, e.g. TRACKING_POLL or QUOTE; upper snake case, at most 32 characters. */
  operation: string;
  outcome: CallOutcome;
  latency_ms: number;
  /** When the call started; defaults to the database clock. */
  occurred_at?: Date;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const MAX_LATENCY_MS = 600000;

/** Validates an event; the message names the field only, never a submitted value. */
export function callEvent(e: CarrierCallInput) {
  const bad = (field: string): never => {
    throw new Error(`Invalid carrier call event: ${field}`);
  };
  if (!UUID.test(e.merchant_id)) bad('merchant_id');
  if (!UUID.test(e.account_id)) bad('account_id');
  if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(e.operation)) bad('operation');
  if (!CALL_OUTCOMES.includes(e.outcome)) bad('outcome');
  if (!Number.isInteger(e.latency_ms) || e.latency_ms < 0 || e.latency_ms > MAX_LATENCY_MS)
    bad('latency_ms');
  if (e.occurred_at !== undefined && Number.isNaN(e.occurred_at.getTime())) bad('occurred_at');
  return {
    merchant_id: e.merchant_id.toLowerCase(),
    account_id: e.account_id.toLowerCase(),
    operation: e.operation,
    outcome: e.outcome,
    latency_ms: e.latency_ms,
    ...(e.occurred_at ? { occurred_at: e.occurred_at } : {}),
  };
}

/**
 * Append-only writer other carrier features call after each provider call (D1). The table holds
 * no payload, credential or recipient data. The composite foreign key rejects an account that
 * does not belong to merchant_id.
 */
@Injectable()
export class CarrierCallRecorder {
  private readonly logger = new Logger(CarrierCallRecorder.name);

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** Pass the caller's transaction client to commit the event with the caller's own write. */
  async record(event: CarrierCallInput, client: Prisma.TransactionClient = this.db) {
    await client.carrierCallEvent.create({ data: callEvent(event) });
  }

  /** For callers whose carrier outcome must not depend on health bookkeeping. */
  async recordBestEffort(event: CarrierCallInput): Promise<boolean> {
    try {
      await this.record(event);
      return true;
    } catch {
      // Field values and driver messages stay out of the log.
      this.logger.warn('carrier call event not recorded');
      return false;
    }
  }
}
