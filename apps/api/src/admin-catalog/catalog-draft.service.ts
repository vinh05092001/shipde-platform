import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CATALOG_REVISION } from '@shipde/contracts';
import type { CarrierCatalogDraft, CarrierCatalogRow } from '@shipde/contracts';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { PrismaService } from '../prisma/prisma.service';
import { authorizeOperator, type PlatformActor } from './admin-catalog.service';
import {
  newRevision,
  notEditable,
  notFound,
  revisionExists,
  ROW_KINDS,
  rowChanges,
  rowTarget,
  unknownCode,
  type RowKind,
} from './catalog-drafts';

type Tx = Prisma.TransactionClient;
type Row = Record<string, unknown>;
/** The two calls the edit needs; every catalog delegate has them with these shapes. */
type RowDelegate = {
  findFirst(args: { where: Row; select: Record<string, true> }): Promise<Row | null>;
  update(args: { where: { id: string }; data: Row; select: Record<string, true> }): Promise<Row>;
};

const DELEGATES: Record<RowKind, (tx: Tx) => RowDelegate> = {
  carriers: (tx) => tx.carrier as unknown as RowDelegate,
  services: (tx) => tx.carrierService as unknown as RowDelegate,
  statuses: (tx) => tx.canonicalStatusReference as unknown as RowDelegate,
  'fee-components': (tx) => tx.feeComponentReference as unknown as RowDelegate,
  mappings: (tx) => tx.catalogCompatibilityMapping as unknown as RowDelegate,
};

export type RowEditInput = { revision: unknown; kind: unknown; id: unknown; body: string | null };

/** FEAT-ADM-01 A2: draft catalog revisions copied from the live set, and row edits (D7-D11). */
@Injectable()
export class CatalogDraftService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** READ COMMITTED, so a concurrent create of the same identifier waits on the key and then sees it. */
  async create(
    actor: PlatformActor,
    body: string | null,
    correlationId: string
  ): Promise<CarrierCatalogDraft> {
    return this.db.$transaction((tx) => this.copy(tx, actor, body, correlationId), {
      isolationLevel: 'ReadCommitted',
    });
  }

  async edit(
    actor: PlatformActor,
    input: RowEditInput,
    correlationId: string
  ): Promise<CarrierCatalogRow> {
    return this.db.$transaction((tx) => this.update(tx, actor, input, correlationId), {
      isolationLevel: 'ReadCommitted',
    });
  }

  /** FEAT-ADM-02 D10: a suspension or role change waits for this command, or it sees that change. */
  private async authorize(tx: Tx, actor: PlatformActor) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR SHARE`;
    await authorizeOperator(tx, actor);
  }

  private async copy(tx: Tx, actor: PlatformActor, body: string | null, correlationId: string) {
    await this.authorize(tx, actor);
    const live = CATALOG_REVISION;
    const revision = newRevision(body, live);
    const claimed = await tx.$queryRaw<unknown[]>`
      INSERT INTO carrier_catalog_drafts (catalog_revision, source_revision, created_by)
      VALUES (${revision}, ${live}, ${actor.userId}::uuid)
      ON CONFLICT DO NOTHING RETURNING catalog_revision`;
    if (claimed.length === 0) throw revisionExists();
    // A revision that already has rows (one created before A2) is never adopted as a draft.
    const used = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM carriers WHERE catalog_revision = ${revision}
      UNION ALL SELECT 1 FROM carrier_services WHERE catalog_revision = ${revision}
      UNION ALL SELECT 1 FROM canonical_status_references WHERE catalog_revision = ${revision}
      UNION ALL SELECT 1 FROM fee_component_references WHERE catalog_revision = ${revision}
      UNION ALL SELECT 1 FROM catalog_compatibility_mappings WHERE catalog_revision = ${revision}
      LIMIT 1`;
    if (used.length > 0) throw revisionExists();
    // D8: new ids and timestamps from the column defaults; services follow their carrier's code.
    const carriers = await tx.$executeRaw`
      INSERT INTO carriers (catalog_revision, code, name, logo_url, is_active, evidence_level, description)
      SELECT ${revision}, code, name, logo_url, is_active, evidence_level, description
      FROM carriers WHERE catalog_revision = ${live}`;
    const services = await tx.$executeRaw`
      INSERT INTO carrier_services (carrier_id, catalog_revision, carrier_code, code, name,
        service_type, description, is_active, evidence_level, source_revision)
      SELECT nc.id, ${revision}, s.carrier_code, s.code, s.name, s.service_type, s.description,
        s.is_active, s.evidence_level, s.source_revision
      FROM carrier_services s
      JOIN carriers oc ON oc.id = s.carrier_id
      JOIN carriers nc ON nc.catalog_revision = ${revision} AND nc.code = oc.code
      WHERE s.catalog_revision = ${live}`;
    const statuses = await tx.$executeRaw`
      INSERT INTO canonical_status_references (catalog_revision, code, category, label, description, stage_order)
      SELECT ${revision}, code, category, label, description, stage_order
      FROM canonical_status_references WHERE catalog_revision = ${live}`;
    const fee_components = await tx.$executeRaw`
      INSERT INTO fee_component_references (catalog_revision, code, name, category, description,
        is_refundable, vat_applicable)
      SELECT ${revision}, code, name, category, description, is_refundable, vat_applicable
      FROM fee_component_references WHERE catalog_revision = ${live}`;
    const mappings = await tx.$executeRaw`
      INSERT INTO catalog_compatibility_mappings (catalog_revision, carrier_code, domain, raw_key,
        canonical_code, disposition)
      SELECT ${revision}, carrier_code, domain, raw_key, canonical_code, disposition
      FROM catalog_compatibility_mappings WHERE catalog_revision = ${live}`;
    const unmapped_mappings = await tx.catalogCompatibilityMapping.count({
      where: { catalogRevision: revision, disposition: 'UNMAPPED' },
    });
    const counts = { carriers, services, statuses, fee_components, mappings, unmapped_mappings };
    // D11: a platform row (no shop): the source and the copied counts only.
    await tx.auditLog.create({
      data: {
        merchant_id: null,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'PLATFORM_CARRIER_CATALOG_DRAFT_CREATED',
        entity_type: 'CarrierCatalogRevision',
        entity_id: revision,
        new_value: { source_revision: live, status: 'DRAFT', counts },
        reason: auditCorrelationReason(correlationId),
      },
    });
    return { catalog_revision: revision, source_revision: live, status: 'DRAFT' as const, counts };
  }

  private async update(tx: Tx, actor: PlatformActor, input: RowEditInput, correlationId: string) {
    await this.authorize(tx, actor);
    // Validated only after authorization, so a non-operator learns nothing about the inputs.
    const { revision, kind, id } = rowTarget(input.revision, input.kind, input.id);
    const changes = rowChanges(kind, input.body);
    // D10: edits of one draft serialize on its register row; only a DRAFT accepts them.
    const draft = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM carrier_catalog_drafts WHERE catalog_revision = ${revision} FOR UPDATE`;
    if (draft[0]?.status !== 'DRAFT') throw notEditable();
    const fields: Record<string, { column: string }> = ROW_KINDS[kind].fields;
    const select: Record<string, true> = { id: true };
    for (const spec of Object.values(fields)) select[spec.column] = true;
    if (kind === 'mappings') select.domain = true;
    const delegate = DELEGATES[kind](tx);
    const before = await delegate.findFirst({ where: { id, catalogRevision: revision }, select });
    if (!before) throw notFound();
    if (kind === 'mappings' && typeof changes.canonical_code === 'string')
      await this.requireCode(tx, revision, before.domain, changes.canonical_code);
    const data: Row = {};
    for (const [key, value] of Object.entries(changes)) data[fields[key].column] = value;
    const after = await delegate.update({ where: { id }, data, select });
    const pick = (row: Row, keys: string[]) =>
      Object.fromEntries(keys.map((key) => [key, row[fields[key].column] ?? null]));
    const changed = Object.keys(changes);
    // D11: the revision plus the changed fields before and after.
    await tx.auditLog.create({
      data: {
        merchant_id: null,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'PLATFORM_CARRIER_CATALOG_ROW_UPDATED',
        entity_type: ROW_KINDS[kind].entity,
        entity_id: id,
        old_value: {
          catalog_revision: revision,
          ...pick(before, changed),
        } as Prisma.InputJsonObject,
        new_value: {
          catalog_revision: revision,
          ...pick(after, changed),
        } as Prisma.InputJsonObject,
        reason: auditCorrelationReason(correlationId),
      },
    });
    const values = pick(after, Object.keys(fields)) as CarrierCatalogRow['values'];
    return { catalog_revision: revision, kind, id, values };
  }

  /** D9: a MAPPED code must exist in the same draft for the mapping's domain. */
  private async requireCode(tx: Tx, revision: string, domain: unknown, code: string) {
    const found =
      domain === 'STATUS'
        ? await tx.$queryRaw<unknown[]>`SELECT 1 FROM canonical_status_references
            WHERE catalog_revision = ${revision} AND code = ${code} LIMIT 1`
        : domain === 'FEE'
          ? await tx.$queryRaw<unknown[]>`SELECT 1 FROM fee_component_references
            WHERE catalog_revision = ${revision} AND code = ${code} LIMIT 1`
          : domain === 'CARRIER_ALIAS'
            ? await tx.$queryRaw<unknown[]>`SELECT 1 FROM carriers
            WHERE catalog_revision = ${revision} AND code::text = ${code} LIMIT 1`
            : [];
    if (found.length === 0) throw unknownCode();
  }
}
