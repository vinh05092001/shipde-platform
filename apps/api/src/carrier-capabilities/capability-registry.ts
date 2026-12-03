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
import { checkCapability, type CapabilityCheckInput } from './capability-check';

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
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
// D5: a reference is a plain id or a bare document URL. A query string, fragment or userinfo may
// carry a signed credential, so a reference containing one is rejected rather than stored. No "@" is
// allowed anywhere, even percent-encoded or in a URL nested inside the path, and a value with "://"
// must be one whole scheme://host[/path] URL with a non-empty host.
const BARE_URL = /^[a-z][a-z0-9+.-]*:\/\/[^/\\@\s]+(?:\/[^\\\s]*)?$/i;

/**
 * Decodes the reference once (null when its escapes are malformed), then keeps decoding ASCII
 * escapes while any remain, so "%2540" cannot hide an "@". A "%" left without two hex digits is a
 * literal percent sign (e.g. "100%25.pdf" names "100%.pdf"), so decoding stops there. Returns every
 * stage; each pass shortens the value, so the loop ends.
 */
function decodedStages(ref: string): string[] | null {
  let value: string;
  try {
    value = decodeURIComponent(ref);
  } catch {
    return null;
  }
  const stages = [ref, value];
  for (;;) {
    // Only an ASCII escape can reveal "@" or another "%"; multi-byte UTF-8 escapes are left as is.
    const next = value.replace(/%([0-7][0-9a-f])/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    );
    if (next === value) return stages;
    stages.push(next);
    value = next;
  }
}

function safeRef(ref: string) {
  // Leading or trailing whitespace could hide a URL from the checks below.
  if (ref !== ref.trim() || /[\p{Cc}\p{Cf}?#]/u.test(ref)) return false;
  const stages = decodedStages(ref);
  if (stages === null || stages.some((stage) => stage.includes('@'))) return false;
  if (!ref.includes('://')) return true;
  if (!BARE_URL.test(ref)) return false;
  try {
    const url = new URL(ref);
    return !!url.hostname && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** Validates evidence; the message names the field only, never a submitted value. */
export function evidenceInput(e: CapabilityEvidenceInput) {
  const bad = (field: string): never => {
    throw new Error(`Invalid capability evidence: ${field}`);
  };
  if (!isId(e.merchant_id)) bad('merchant_id');
  if (!isId(e.account_id)) bad('account_id');
  if (!oneOf(ENVIRONMENTS, e.environment)) bad('environment');
  if (!oneOf(CAPABILITIES, e.capability)) bad('capability');
  if (!oneOf(SUPPORT, e.support)) bad('support');
  if (!oneOf(EVIDENCE_LEVELS, e.evidence_level)) bad('evidence_level');
  if (!oneOf(SOURCES, e.source)) bad('source');
  const ref = e.source_ref ?? null;
  if (ref !== null && (typeof ref !== 'string' || !ref.trim() || ref.length > 200 || !safeRef(ref)))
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
   * account is not this merchant's or not in this environment. The account row stays share-locked
   * until the write commits, so its environment cannot change in between. Pass the caller's
   * interactive transaction to commit with the caller's own write; a root client is refused by the
   * type and, if forced through, still wrapped in its own transaction so the lock holds.
   */
  async record(
    input: CapabilityEvidenceInput,
    client?: Prisma.TransactionClient & { $transaction?: never }
  ): Promise<'RECORDED' | 'STALE'> {
    const e = evidenceInput(input);
    const root = (client ?? this.db) as Partial<Pick<PrismaService, '$transaction'>>;
    if (client && typeof root.$transaction !== 'function') return this.write(client, e);
    return (root as PrismaService).$transaction((tx) => this.write(tx, e));
  }

  private async write(
    client: Prisma.TransactionClient,
    e: ReturnType<typeof evidenceInput>
  ): Promise<'RECORDED' | 'STALE'> {
    const account = await client.$queryRaw<{ id: string }[]>`
      SELECT id FROM carrier_accounts
      WHERE merchant_id = ${e.merchant_id}::uuid AND id = ${e.account_id}::uuid
        AND environment = ${e.environment}
      FOR SHARE`;
    if (!account.length) throw new Error('Invalid capability evidence: account');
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

  /**
   * Capability check for command paths (A2, D9): call it in the command's transaction before any
   * carrier call and map a refusal to the command's own canonical error.
   */
  check(client: Prisma.TransactionClient, input: CapabilityCheckInput) {
    return checkCapability(client, input, (tx, merchant, ids) =>
      this.evidenceFor(tx, merchant, ids)
    );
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
