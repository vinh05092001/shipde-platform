import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type RateContractVersion, type RateRule } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { RateVersion } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';
import { ZONES, isUuid, type RateVersionInput } from './rate-version-input';

/** D5: reading uses the contract-rate grant; authoring a draft uses the rate/policy author grant. */
export const VIEW_PERMISSION = 'reconciliation:view_contract_rates';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

/** The session actor with its tenant resolved; sessions without a shop never get here. */
export type RateActor = ActorContext & { merchantId: string; userId: string };

export const notFound = (): never => {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy biểu giá');
};
export const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với biểu giá');
};
const sessionInvalid = () =>
  new CanonicalApiException(401, 'SESSION_INVALID', 'Phiên đăng nhập đã hết hạn', false, 'LOGIN');

/** The locked actor recheck skips the inactivity limit; SessionService's own rule decides. */
export async function assertSessionActive(tx: Prisma.TransactionClient, actor: RateActor) {
  if (!actor.sessionId) throw sessionInvalid();
  const session = await tx.deviceSession.findFirst({
    where: { id: actor.sessionId, user_id: actor.userId },
    select: { status: true, expires_at: true, last_active_at: true },
  });
  if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date()))
    throw sessionInvalid();
}

/** D4: a stored amount outside 0..2^53-1 cannot be returned exactly, so the read fails closed. */
function vnd(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu biểu giá không hợp lệ', false);
  }
  return Number(value);
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
export const UUID_ONLY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Zones in vocabulary order, brackets ascending; the extra step sits on the last bracket. */
export function toRateVersion(row: RateContractVersion & { rules: RateRule[] }): RateVersion {
  const zones = ZONES.flatMap((zone) => {
    const rules = row.rules
      .filter((r) => r.zone === zone)
      .sort((a, b) => a.weight_to_g - b.weight_to_g);
    if (!rules.length) return [];
    const last = rules[rules.length - 1];
    return [
      {
        zone,
        brackets: rules.map((r) => ({ up_to_g: r.weight_to_g, fee_vnd: vnd(r.fee_vnd) })),
        extra_step:
          last.step_g !== null && last.step_fee_vnd !== null
            ? { step_g: last.step_g, fee_vnd: vnd(last.step_fee_vnd) }
            : null,
      },
    ];
  });
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    service_code: row.service_code,
    version: row.version,
    status: row.status as RateVersion['status'],
    effective_from: day(row.effective_from) as string,
    effective_to: day(row.effective_to),
    source_reference: row.source_reference,
    volumetric_divisor: row.volumetric_divisor,
    weight_rounding_step_g: row.weight_rounding_step_g,
    vat_rate_bps: row.vat_rate_bps,
    prices_include_vat: row.prices_include_vat,
    vat_rounding: row.vat_rounding as RateVersion['vat_rounding'],
    zones,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    submitted_by: row.submitted_by,
    submitted_at: row.submitted_at?.toISOString() ?? null,
    reviewed_by: row.reviewed_by,
    reviewed_at: row.reviewed_at?.toISOString() ?? null,
    review_note: row.review_note,
  };
}

/** D2: owners and `*` grants see every carrier account; others only their listed accounts. */
export async function accountFilter(tx: Prisma.TransactionClient, actor: RateActor) {
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { role: true, custom_role_id: true, carrier_account_scopes: true },
  });
  if (!user) return forbidden();
  const scopes = user.carrier_account_scopes;
  if ((user.role === 'OWNER' && !user.custom_role_id) || scopes.includes('*')) return {};
  return { carrier_account_id: { in: scopes.filter(isUuid).map((s) => s.toLowerCase()) } };
}

/** FEAT-RATE-02 A1: tenant-owned DRAFT rate versions per carrier account and service. */
@Injectable()
export class RateVersionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D2: READ COMMITTED on purpose. The author grant is re-read under row locks first, then the
   * carrier account row is locked; the next statement takes a fresh snapshot, so a create that
   * waited on that lock sees the version committed before it. The unique index is the backstop.
   */
  async create(actor: RateActor, input: RateVersionInput, correlationId: string) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          if (!permSet.has(AUTHOR_PERMISSION)) forbidden();
          await assertSessionActive(tx, actor);
          const scope = await accountFilter(tx, actor);
          const allowed = scope.carrier_account_id?.in;
          if (allowed && !allowed.includes(input.carrier_account_id)) notFound();
          const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM carrier_accounts
          WHERE id = ${input.carrier_account_id}::uuid AND merchant_id = ${merchantId}::uuid
          FOR NO KEY UPDATE`;
          if (!locked.length) notFound();
          const { zones, ...header } = input;
          const last = await tx.rateContractVersion.findFirst({
            where: {
              merchant_id: merchantId,
              carrier_account_id: input.carrier_account_id,
              service_code: input.service_code,
            },
            orderBy: { version: 'desc' },
            select: { version: true },
          });
          const row = await tx.rateContractVersion.create({
            data: {
              ...header,
              merchant_id: merchantId,
              version: (last?.version ?? 0) + 1,
              status: 'DRAFT',
              created_by: userId,
            },
          });
          const rules = zones.flatMap((z) =>
            z.brackets.map((b, i) => {
              const isLast = i === z.brackets.length - 1;
              return {
                merchant_id: merchantId,
                version_id: row.id,
                zone: z.zone,
                weight_from_g: i === 0 ? 0 : z.brackets[i - 1].up_to_g,
                weight_to_g: b.up_to_g,
                fee_vnd: BigInt(b.fee_vnd),
                step_g: isLast && z.extra_step ? z.extra_step.step_g : null,
                step_fee_vnd: isLast && z.extra_step ? BigInt(z.extra_step.fee_vnd) : null,
              };
            })
          );
          await tx.rateRule.createMany({ data: rules });
          // D6: structured fields only; free text and non-UUID correlation ids stay out of audit.
          const correlation = UUID_ONLY.test(correlationId) ? correlationId : undefined;
          const metadata = {
            ...(correlation && { correlation_id: correlation }),
            carrier_account_id: row.carrier_account_id,
            service_code: row.service_code,
            version: row.version,
            status: row.status,
            zones: zones.map((z) => z.zone),
            bracket_count: rules.length,
          };
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'rate_version.draft_created',
              entity_type: 'rate_contract_version',
              entity_id: row.id,
              new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
              reason: correlation ? `correlation_id:${correlation}` : null,
            },
          });
          const stored = await tx.rateRule.findMany({
            where: { merchant_id: merchantId, version_id: row.id },
          });
          return toRateVersion({ ...row, rules: stored });
          // Explicit: a REPEATABLE READ database default would keep the pre-lock snapshot (D2).
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Phiên bản vừa được tạo, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  /** D9: a foreign, out-of-grant, missing or malformed id is the same 404. Plain reads only. */
  async get(actor: RateActor, id: string) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(VIEW_PERMISSION)) forbidden();
        const scope = await accountFilter(tx, actor);
        if (!isUuid(id)) return notFound();
        const row = await tx.rateContractVersion.findFirst({
          where: { id: id.toLowerCase(), merchant_id: actor.merchantId, ...scope },
          include: { rules: true },
        });
        return row ? toRateVersion(row) : notFound();
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }
}
