import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import type { RateTestExampleInput } from './rate-test-example-input';
import { runExample, runExamples, toRateTestExample } from './rate-test-example-check';
import { isUuid } from './rate-version-input';
import {
  AUTHOR_PERMISSION,
  UUID_ONLY,
  VIEW_PERMISSION,
  accountFilter,
  assertSessionActive,
  forbidden,
  notFound,
  toRateVersion,
  type RateActor,
} from './rate-versions.service';

/** D9: at most this many examples per version. */
export const MAX_EXAMPLES_PER_VERSION = 50;

const refuse = (code: string, message: string): never => {
  throw new CanonicalApiException(409, code, message);
};
const conflict = () =>
  new CanonicalApiException(409, 'CONFLICT', 'Biểu giá đang được xử lý, hãy thử lại', true);

/** FEAT-RATE-05 A2: named test examples per rate version, re-run on every read and at approval. */
@Injectable()
export class RateTestExamplesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D9: READ COMMITTED with the version row locked FOR SHARE, so submit and approve (FOR UPDATE)
   * wait for this insert, and an insert that waited sees their committed status and gets 409.
   * Order: grant, session, carrier account grant, version (404), body (400), state, limit, name;
   * the body is read only after the version is found, so a foreign id learns nothing from it.
   */
  async create(
    actor: RateActor,
    id: string,
    readInput: () => RateTestExampleInput,
    correlationId: string
  ) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          if (!permSet.has(AUTHOR_PERMISSION)) forbidden();
          await assertSessionActive(tx, actor);
          const scope = await accountFilter(tx, actor);
          if (!isUuid(id)) notFound();
          const [locked] = await tx.$queryRaw<{ id: string; status: string; account: string }[]>`
            SELECT id, status, carrier_account_id::text AS account
            FROM rate_contract_versions
            WHERE id = ${id.toLowerCase()}::uuid AND merchant_id = ${merchantId}::uuid
            FOR SHARE`;
          if (!locked) return notFound();
          const allowed = scope.carrier_account_id?.in;
          if (allowed && !allowed.includes(locked.account.toLowerCase())) notFound();
          const input = readInput();
          if (locked.status !== 'DRAFT')
            refuse('INVALID_STATE_TRANSITION', 'Chỉ thêm ví dụ vào biểu giá nháp');
          const where = { merchant_id: merchantId, version_id: locked.id };
          if ((await tx.rateTestExample.count({ where })) >= MAX_EXAMPLES_PER_VERSION)
            refuse('EXAMPLE_LIMIT_REACHED', 'Biểu giá đã đủ số ví dụ kiểm thử');
          if (await tx.rateTestExample.findFirst({ where: { ...where, name: input.name } }))
            refuse('DUPLICATE_EXAMPLE_NAME', 'Tên ví dụ đã được dùng cho biểu giá này');
          const box = input.dimensions_cm;
          const row = await tx.rateTestExample.create({
            data: {
              ...where,
              name: input.name,
              zone: input.zone,
              actual_weight_g: input.actual_weight_g,
              length_cm: box?.length ?? null,
              width_cm: box?.width ?? null,
              height_cm: box?.height ?? null,
              expected_total_vnd:
                input.expected_total_vnd === null ? null : BigInt(input.expected_total_vnd),
              created_by: userId,
            },
          });
          // D9: structured fields only; the example name never enters the audit.
          const correlation = UUID_ONLY.test(correlationId) ? correlationId : undefined;
          const metadata = {
            ...(correlation && { correlation_id: correlation }),
            version_id: locked.id,
            example_id: row.id,
            zone: row.zone,
            expects_total: row.expected_total_vnd !== null,
          };
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'rate_version.example_added',
              entity_type: 'rate_contract_version',
              entity_id: locked.id,
              new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
              reason: correlation ? `correlation_id:${correlation}` : null,
            },
          });
          const version = await tx.rateContractVersion.findFirstOrThrow({
            where: { id: locked.id, merchant_id: merchantId },
            include: { rules: true },
          });
          return runExample(toRateVersion(version), toRateTestExample(row));
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        refuse('DUPLICATE_EXAMPLE_NAME', 'Tên ví dụ đã được dùng cho biểu giá này');
      if (!(err instanceof CanonicalApiException) && isDeadlockOrSerializationError(err))
        throw conflict();
      throw err;
    }
  }

  /** D11: same access and 404 as the version read; every example re-run on the current terms. */
  async list(actor: RateActor, id: string) {
    return this.db.$transaction(
      async (tx) => {
        const permissions = await readActorPermissions(tx, this.rbac, actor);
        if (!permissions.has(VIEW_PERMISSION)) forbidden();
        const scope = await accountFilter(tx, actor);
        if (!isUuid(id)) return notFound();
        const row = await tx.rateContractVersion.findFirst({
          where: { id: id.toLowerCase(), merchant_id: actor.merchantId, ...scope },
          include: { rules: true, test_examples: true },
        });
        if (!row) return notFound();
        const { test_examples, ...version } = row;
        return runExamples(toRateVersion(version), test_examples);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }
}
