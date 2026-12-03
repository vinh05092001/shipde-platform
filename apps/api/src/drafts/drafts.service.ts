import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { resolveFormDraftTtlMs, type AppConfig } from '@shipde/config';
import type { FormDraft } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import type { DraftClaim, DraftForm, DraftSave } from './drafts.forms';
import { auditCorrelationId } from '../audit/audit-correlation';

type DraftRow = {
  form_key: string;
  fields: Prisma.JsonValue;
  version: number;
  updated_at: Date;
  expires_at: Date;
};

function view(row: DraftRow): FormDraft {
  return {
    form_key: row.form_key as FormDraft['form_key'],
    version: row.version,
    fields: row.fields as FormDraft['fields'],
    saved_at: row.updated_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
  };
}

/**
 * Discard and purge end a draft at the epoch rather than at this instance's clock, so an instance
 * whose clock runs behind still treats it as ended and cannot serve or accept a stale version.
 */
export const DISCARDED_AT = new Date(0);

function forbidden(): never {
  throw new CanonicalApiException(
    403,
    'FORBIDDEN_PERMISSION_REQUIRED',
    'Bạn không có quyền dùng bản nháp của biểu mẫu này'
  );
}

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không có bản nháp để khôi phục');
}

/** Unsent form input kept per shop, user and form (FEAT-COM-08 Slice A1). */
@Injectable()
export class DraftsService {
  /** Configured lifetime from the latest save (D3, FORM_DRAFT_TTL_DAYS). */
  private readonly ttlMs: number;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(APP_CONFIG) config: Partial<AppConfig>
  ) {
    this.ttlMs = resolveFormDraftTtlMs(config);
  }

  private key(actor: ActorContext, form: DraftForm) {
    return { merchant_id: actor.merchantId, user_id: actor.userId, form_key: form.key };
  }

  private async authorized(tx: Prisma.TransactionClient, actor: ActorContext, form: DraftForm) {
    if (!actor.merchantId) forbidden();
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(form.permission)) forbidden();
  }

  /** Reads take no locks: the actor comes from the live session, permissions from current grants. */
  async read(actor: ActorContext, form: DraftForm) {
    const allowed =
      actor.merchantId &&
      actor.role !== 'PLATFORM_ADMIN' &&
      (await this.rbac.actorHasPermissions(actor, [form.permission]));
    if (!allowed) forbidden();
    const row = await this.db.formDraft.findUnique({
      where: { merchant_id_user_id_form_key: this.key(actor, form) },
    });
    if (!row || row.expires_at.getTime() <= Date.now()) return notFound();
    return view(row);
  }

  /**
   * Saves when `version` matches the live draft, or is null when there is none (D4). The row outlives
   * discard and expiry as a tombstone, so a new draft continues the version sequence and a save based
   * on any earlier read conflicts. For the draft lifetime after a discard, only a save sending the
   * tombstone's own version (learned from this 409 after the discard) starts a new draft (D8).
   */
  async save(actor: ActorContext, form: DraftForm, input: DraftSave, correlationId: string) {
    return this.db.extended.$transaction(async (tx: Prisma.TransactionClient) => {
      // The actor row lock serializes this user's saves, so the version check cannot race.
      await this.authorized(tx, actor, form);
      const where = { merchant_id_user_id_form_key: this.key(actor, form) };
      const current = await tx.formDraft.findUnique({ where });
      const now = Date.now();
      const live = current && current.expires_at.getTime() > now ? current : null;
      const held = !live && (current?.discarded_until?.getTime() ?? 0) > now ? current : null;
      if (held && input.version !== held.version) {
        // A save sent before the discard (its answer may have been lost) never recreates it.
        throw new CanonicalApiException(
          409,
          'DRAFT_DISCARDED',
          'Bản nháp đã được huỷ',
          false,
          'Bắt đầu bản nháp mới với discarded_version',
          undefined,
          undefined,
          {
            current_version: null,
            discarded_version: held.version,
            // Whose create wrote this tombstone (null: a DELETE or purge), so a form ends its
            // text only for a tombstone its own create wrote (D8).
            discarded_by_create: held.discarded_by_create ?? null,
          }
        );
      }
      if (!held && (live?.version ?? null) !== input.version) {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Bản nháp đã được lưu ở nơi khác',
          false,
          'Tải lại bản nháp mới nhất trước khi lưu',
          undefined,
          undefined,
          { current_version: live?.version ?? null }
        );
      }
      const data = {
        fields: input.fields,
        version: (current?.version ?? 0) + 1,
        expires_at: new Date(now + this.ttlMs),
        discarded_until: null,
        writer: input.writer,
        discarded_by_create: null,
      };
      const row = await tx.formDraft.upsert({
        where,
        create: { ...this.key(actor, form), ...data },
        update: live ? data : { ...data, created_at: new Date() },
      });
      if (!live)
        await this.audit(tx, actor, form, 'FORM_DRAFT_STARTED', row.version, correlationId);
      return view(row);
    });
  }

  /**
   * Discards the draft the client last saw (D8): `expected` is its version, or null when the client
   * knows no live draft. A live draft of another version is newer (another tab, a session signed in
   * again) and is never erased: 409 CONFLICT with its version, nothing written. Otherwise the fields
   * are cleared, the row ends at the epoch and stays as a tombstone (D4) under a new version, held
   * for the draft lifetime so a save sent earlier cannot recreate it. A repeat of a discard that
   * already succeeded finds its held tombstone (newer than `expected`) and writes nothing.
   */
  async discard(
    actor: ActorContext,
    form: DraftForm,
    expected: number | null,
    correlationId: string
  ) {
    await this.db.extended.$transaction(async (tx: Prisma.TransactionClient) => {
      // The actor row lock serializes this user's saves and discards, so the check cannot race.
      await this.authorized(tx, actor, form);
      const where = { merchant_id_user_id_form_key: this.key(actor, form) };
      const current = await tx.formDraft.findUnique({ where });
      const now = Date.now();
      const live = current && current.expires_at.getTime() > now ? current : null;
      if (live && live.version !== expected) {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Bản nháp đã được lưu ở nơi khác',
          false,
          'Tải lại bản nháp mới nhất trước khi huỷ',
          undefined,
          undefined,
          { current_version: live.version }
        );
      }
      const held = !live && (current?.discarded_until?.getTime() ?? 0) > now;
      if (held && current && (expected === null || current.version > expected)) return;
      const tombstone = {
        fields: {},
        version: (current?.version ?? 0) + 1,
        expires_at: DISCARDED_AT,
        discarded_until: new Date(now + this.ttlMs),
        writer: null,
        discarded_by_create: null,
      };
      await tx.formDraft.upsert({
        where,
        create: { ...this.key(actor, form), ...tombstone },
        update: tombstone,
      });
      if (live)
        await this.audit(tx, actor, form, 'FORM_DRAFT_DISCARDED', live.version, correlationId);
    });
  }

  /**
   * AC-COM-08-10, D8: the create that made a ticket discards the form's draft in its own
   * transaction, after the caller locked and authorized the actor (the form's own permission), so
   * it is serialized with this user's saves and discards. A live draft that is newer than
   * `claim.version` and was not written by `claim.writer` is another tab's or session's work and
   * is kept untouched. Otherwise the draft ends as a held tombstone at the next version, written
   * even when no live draft exists: a save the form sent before the create (in flight, or its
   * answer lost) then lands on it and is refused with DRAFT_DISCARDED instead of reappearing.
   */
  async discardSubmitted(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    form: DraftForm,
    claim: DraftClaim,
    correlationId: string
  ) {
    const where = { merchant_id_user_id_form_key: this.key(actor, form) };
    const current = await tx.formDraft.findUnique({ where });
    const now = Date.now();
    const live = current && current.expires_at.getTime() > now ? current : null;
    const ownSave = claim.writer !== null && live?.writer === claim.writer;
    if (live && live.version > (claim.version ?? 0) && !ownSave) return;
    const tombstone = {
      fields: {},
      version: (current?.version ?? 0) + 1,
      expires_at: DISCARDED_AT,
      discarded_until: new Date(now + this.ttlMs),
      writer: null,
      // The tombstone names this create, so only the form that sent it ends its text (D8).
      discarded_by_create: claim.createId,
    };
    await tx.formDraft.upsert({
      where,
      create: { ...this.key(actor, form), ...tombstone },
      update: tombstone,
    });
    if (live)
      await this.audit(tx, actor, form, 'FORM_DRAFT_DISCARDED', live.version, correlationId);
  }

  // Drafts hold free text that can contain addresses or phone numbers: audit facts, never values.
  private async audit(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    form: DraftForm,
    action: string,
    version: number,
    correlation_id: string
  ) {
    await tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type: 'FormDraft',
        entity_id: form.key,
        new_value: {
          correlation_id: auditCorrelationId(correlation_id),
          form_key: form.key,
          version,
        },
      },
    });
  }
}
