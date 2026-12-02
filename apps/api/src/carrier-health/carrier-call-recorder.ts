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

const text = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value);

/**
 * Validates an event from any caller, typed or not: each field is type-checked before use, and
 * the message names the field only, never a submitted value.
 */
export function callEvent(e: CarrierCallInput) {
  const bad = (field: string): never => {
    throw new Error(`Invalid carrier call event: ${field}`);
  };
  if (!e || typeof e !== 'object') bad('event');
  const at: unknown = e.occurred_at;
  if (!text(e.merchant_id, UUID)) bad('merchant_id');
  if (!text(e.account_id, UUID)) bad('account_id');
  if (!text(e.operation, /^[A-Z][A-Z0-9_]{0,31}$/)) bad('operation');
  if (!(CALL_OUTCOMES as readonly unknown[]).includes(e.outcome)) bad('outcome');
  if (!Number.isInteger(e.latency_ms) || e.latency_ms < 0 || e.latency_ms > MAX_LATENCY_MS)
    bad('latency_ms');
  if (at !== undefined && !(at instanceof Date && !Number.isNaN(at.getTime()))) bad('occurred_at');
  return {
    merchant_id: e.merchant_id.toLowerCase(),
    account_id: e.account_id.toLowerCase(),
    operation: e.operation,
    outcome: e.outcome,
    latency_ms: e.latency_ms,
    ...(at instanceof Date ? { occurred_at: at } : {}),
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
