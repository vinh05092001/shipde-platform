import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { TrackingStatusMappingVersionPublished } from '@shipde/contracts';
import { authorizePlatformAdmin, type PlatformActor } from '../admin-jobs/admin-jobs.service';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { parsePublishInput, type MappingVersionInput } from './publish-input';

export const PUBLISH_AUDIT_ACTION = 'TRACKING_STATUS_MAPPING_VERSION_PUBLISHED';

export function invalidPublication(fields: ReturnType<typeof parsePublishInput>['fields']) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Phiên bản ánh xạ không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** D11: a repeated label or start, or a start not after the carrier's latest. Nothing is stored. */
export function versionConflict() {
  return new CanonicalApiException(
    409,
    'MAPPING_VERSION_CONFLICT',
    'Phiên bản hoặc thời điểm hiệu lực trùng hoặc không sau phiên bản mới nhất của hãng'
  );
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

/** FEAT-TRK-03 A2: platform operators publish one immutable, evidenced mapping version. */
@Injectable()
export class StatusMappingPublishService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * READ COMMITTED, so the operator's user lock sees a suspension committed while it waited and the
   * latest-start read after the carrier lock sees every publication committed before it (D9, D11).
   * The version, its entries and the audit row commit together or not at all (D12).
   */
  async publish(
    actor: PlatformActor,
    body: string | null | undefined,
    correlationId: string
  ): Promise<TrackingStatusMappingVersionPublished> {
    try {
      return await this.db.$transaction((tx) => this.apply(tx, actor, body, correlationId), {
        isolationLevel: 'ReadCommitted',
      });
    } catch (err) {
      // The unique (carrier, label) and (carrier, start) keys back up the check below (D3).
      if (isUniqueViolation(err)) throw versionConflict();
      throw err;
    }
  }

  private async apply(
    tx: Prisma.TransactionClient,
    actor: PlatformActor,
    body: string | null | undefined,
    correlationId: string
  ): Promise<TrackingStatusMappingVersionPublished> {
    // D9: hold the operator's user row until commit, so a concurrent suspension or role change
    // waits for this command, or this command waits for it and then sees it.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR SHARE`;
    await authorizePlatformAdmin(tx, actor);
    // Validated only after authorization, so a non-operator learns nothing about the body.
    const parsed = parsePublishInput(body, new Date());
    if (parsed.fields) throw invalidPublication(parsed.fields);
    const input = parsed.input;
    // D11: one publication per carrier at a time, so two cannot both pass the latest-start check.
    const key = `trk03-publish:${input.carrierCode}`;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    const effectiveFrom = input.effectiveFrom ?? new Date();
    const latest = await tx.trackingStatusMappingVersion.findFirst({
      where: { carrierCode: input.carrierCode },
      orderBy: { effectiveFrom: 'desc' },
      select: { effectiveFrom: true },
    });
    if (latest && latest.effectiveFrom.getTime() >= effectiveFrom.getTime()) {
      throw versionConflict();
    }
    const stored = await this.store(tx, input, effectiveFrom);
    // D12: a platform row (no shop) with provenance and a count; entries are on the version itself.
    await tx.auditLog.create({
      data: {
        merchant_id: null,
        user_id: actor.userId,
        actor: actor.userId,
        action: PUBLISH_AUDIT_ACTION,
        entity_type: 'TrackingStatusMappingVersion',
        entity_id: stored.id,
        new_value: {
          carrier_code: stored.carrier_code,
          version: stored.version,
          effective_from: stored.effective_from,
          source: stored.source,
          evidence_ref: stored.evidence_ref,
          entry_count: stored.entries.length,
        },
        reason: auditCorrelationReason(correlationId),
      },
    });
    return stored;
  }

  private async store(
    tx: Prisma.TransactionClient,
    input: MappingVersionInput,
    effectiveFrom: Date
  ): Promise<TrackingStatusMappingVersionPublished> {
    const row = await tx.trackingStatusMappingVersion.create({
      data: {
        carrierCode: input.carrierCode,
        version: input.version,
        effectiveFrom,
        source: input.source,
        evidenceRef: input.evidenceRef,
        entries: { create: input.entries },
      },
      select: { id: true, createdAt: true },
    });
    return {
      id: row.id,
      carrier_code: input.carrierCode,
      version: input.version,
      effective_from: effectiveFrom.toISOString(),
      source: input.source,
      evidence_ref: input.evidenceRef,
      entries: input.entries.map((e) => ({
        raw_status: e.rawStatus,
        canonical_status: e.canonicalStatus,
      })),
      created_at: row.createdAt.toISOString(),
    };
  }
}
