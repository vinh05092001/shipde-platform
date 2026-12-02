import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CAPABILITIES,
  ENVIRONMENTS,
  EVIDENCE_LEVELS,
  SOURCES,
  SUPPORT,
  type Environment,
  type EvidenceLevel,
  type EvidenceRow,
  type Source,
  type Support,
} from './capability-catalog';

export interface CapabilityEvidenceInput {
  merchant_id: string;
  account_id: string;
  environment: Environment;
  capability: string;
  support: Support;
  evidence_level: EvidenceLevel;
  source: Source;
  /** Non-secret reference such as a command id or document URL; at most 200 characters. */
  source_ref?: string | null;
  observed_at: Date;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const oneOf = (list: readonly string[], value: unknown) => list.includes(value as string);

/** Validates evidence; the message names the field only, never a submitted value. */
export function evidenceInput(e: CapabilityEvidenceInput) {
  const bad = (field: string): never => {
    throw new Error(`Invalid capability evidence: ${field}`);
  };
  if (!UUID.test(e.merchant_id)) bad('merchant_id');
  if (!UUID.test(e.account_id)) bad('account_id');
  if (!oneOf(ENVIRONMENTS, e.environment)) bad('environment');
  if (!oneOf(CAPABILITIES, e.capability)) bad('capability');
  if (!oneOf(SUPPORT, e.support)) bad('support');
  if (!oneOf(EVIDENCE_LEVELS, e.evidence_level)) bad('evidence_level');
  if (!oneOf(SOURCES, e.source)) bad('source');
  const ref = e.source_ref ?? null;
  if (
    ref !== null &&
    (typeof ref !== 'string' || !ref.trim() || ref.length > 200 || /\p{Cc}/u.test(ref))
  )
    bad('source_ref');
  if (!(e.observed_at instanceof Date) || Number.isNaN(e.observed_at.getTime())) bad('observed_at');
  return {
    ...e,
    merchant_id: e.merchant_id.toLowerCase(),
    account_id: e.account_id.toLowerCase(),
    source_ref: ref,
  };
}

/**
 * Current capability evidence per (merchant, account, environment, capability) (D1). Exported for
 * producers such as the FEAT-CAR-04 connection test; it never calls a carrier.
 */
@Injectable()
export class CapabilityRegistry {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * Upserts evidence when it is at least as new as the stored observation (D5). Throws when the
   * account is not this merchant's or not in this environment. Pass the caller's transaction to
   * commit with the caller's own write.
   */
  async record(
    input: CapabilityEvidenceInput,
    client: Prisma.TransactionClient = this.db
  ): Promise<'RECORDED' | 'STALE'> {
    const e = evidenceInput(input);
    const account = await client.carrierAccount.findFirst({
      where: { merchant_id: e.merchant_id, id: e.account_id, environment: e.environment },
      select: { id: true },
    });
    if (!account) throw new Error('Invalid capability evidence: account');
    const written = await client.$executeRaw`
      INSERT INTO carrier_capability_evidence (id, merchant_id, account_id, environment,
        capability, support, evidence_level, source, source_ref, observed_at)
      VALUES (${randomUUID()}::uuid, ${e.merchant_id}::uuid, ${e.account_id}::uuid,
        ${e.environment}, ${e.capability}, ${e.support}, ${e.evidence_level}, ${e.source},
        ${e.source_ref}, ${e.observed_at})
      ON CONFLICT (merchant_id, account_id, environment, capability) DO UPDATE SET
        support = EXCLUDED.support, evidence_level = EXCLUDED.evidence_level,
        source = EXCLUDED.source, source_ref = EXCLUDED.source_ref,
        observed_at = EXCLUDED.observed_at, recorded_at = now()
      WHERE carrier_capability_evidence.observed_at <= EXCLUDED.observed_at`;
    return written === 1 ? 'RECORDED' : 'STALE';
  }

  /** Stored evidence for the given accounts of one merchant; an empty id list reads nothing. */
  async evidenceFor(
    client: Prisma.TransactionClient,
    merchant_id: string,
    account_ids: string[]
  ): Promise<(EvidenceRow & { account_id: string })[]> {
    if (!account_ids.length) return [];
    return client.carrierCapabilityEvidence.findMany({
      where: { merchant_id, account_id: { in: account_ids } },
      select: {
        account_id: true,
        environment: true,
        capability: true,
        support: true,
        evidence_level: true,
        source: true,
        source_ref: true,
        observed_at: true,
      },
      // Bounded by the unique key: at most one row per account, environment and capability.
      take: account_ids.length * ENVIRONMENTS.length * CAPABILITIES.length,
    });
  }
}
