import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { OrderValidation } from '@shipde/contracts';
import {
  activeReference,
  referenceUnavailable,
  resolveCanonical,
} from '../addresses/canonical-address';
import { AddressReferenceStore } from '../addresses/reference-store';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  ORDER_CREATE,
  ORDER_VIEW,
  inScopeSnapshot,
  orderScopes,
  orderWritable,
} from './order-scope';
import { similarOrderExists } from './order-similar';
import {
  ISSUE_MESSAGES,
  issue,
  localChecks,
  validationResult,
  type IssueCode,
  type LocalChecks,
} from './order-validation';
import { PII_UNMASK } from './order-view';

function forbidden(code: string, message: string): never {
  throw new CanonicalApiException(403, code, message);
}

/**
 * FEAT-SRC-03 order validation. Nothing is written: no order, no audit row. Permission, scope, the
 * sender origin and the duplicate lookup all come from one repeatable-read snapshot, so the result
 * describes one consistent state of the shop.
 */
@Injectable()
export class OrdersValidateService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(AddressReferenceStore) private readonly reference: AddressReferenceStore
  ) {}

  async validate(actor: ActorContext, body: unknown, correlationId: string) {
    const merchant_id = actor.merchantId;
    if (!merchant_id || !actor.sessionId) forbidden('FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const local = localChecks(body);
    const data: OrderValidation = await inScopeSnapshot(
      this.db,
      async (tx: Prisma.TransactionClient) => {
        const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(ORDER_CREATE))
          forbidden('FORBIDDEN_PERMISSION_REQUIRED', 'Bạn không có quyền tạo đơn hàng');
        const blocking = [...local.blocking];
        const warnings = [...local.warnings];
        const scopes = await orderScopes(tx, actorSnapshot, permSet);
        const writable = await this.origin(tx, merchant_id, local, blocking, async (origin) =>
          orderWritable(scopes, origin)
        );
        if (writable && !local.failed.has('source_order_code')) {
          const taken = await tx.order.findFirst({
            where: { merchant_id, order_code: local.input.source_order_code },
            select: { id: true },
          });
          if (taken) blocking.push(issue('source_order_code', 'DUPLICATE_ORDER_CODE'));
        }
        // D11: a similar recent order warns only an actor who may read orders and see recipient
        // phones unmasked (pii:unmask), since a match confirms a stored phone; only orders inside the
        // read scope count, and like the code lookup it needs an origin the actor may write to.
        const { failed, input } = local;
        const comparable = !failed.has('recipient.phone') && !failed.has('expected_cod_vnd');
        if (writable && comparable && permSet.has(ORDER_VIEW) && permSet.has(PII_UNMASK)) {
          const match = { phone: input.recipient.phone, cod_vnd: input.expected_cod_vnd };
          if (await similarOrderExists(tx, merchant_id, match, scopes))
            warnings.push(issue('recipient.phone', 'POSSIBLE_DUPLICATE'));
        }
        await this.address(tx, local, blocking);
        return validationResult(blocking, warnings);
      },
      // A reference read still aborted on the last snapshot is the retryable 503 (D12.8).
      referenceUnavailable
    );
    return { data, meta: { correlation_id: correlationId } };
  }

  /** The address check create runs (FEAT-ADR-01 D12.6), reported as a blocking issue. */
  private async address(
    tx: Prisma.TransactionClient,
    { input, failed }: LocalChecks,
    blocking: LocalChecks['blocking']
  ) {
    if ([...failed].some((field) => field === 'address' || field.startsWith('address.'))) return;
    const { address } = input;
    // Read on the snapshot's own connection after its other locks, as create does (D12.2).
    const set = await activeReference(this.reference, tx, 'snapshot');
    try {
      resolveCanonical(address, address.canonical ?? null, set, 'address.canonical');
    } catch (error) {
      if (!(error instanceof CanonicalApiException)) throw error;
      for (const { field, code } of error.fields ?? [])
        if (Object.hasOwn(ISSUE_MESSAGES, code)) blocking.push(issue(field, code as IssueCode));
    }
  }

  /**
   * Resolves the sender warehouse and optional branch as create does (active rows of this shop) and
   * reports a missing one as a blocking issue. An origin outside the actor's write scope is refused
   * with 403, as create refuses it. Returns true only for a resolved origin the actor may write to;
   * the duplicate lookup runs only then, so it never answers more than a create would.
   */
  private async origin(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    { input, failed }: LocalChecks,
    blocking: LocalChecks['blocking'],
    allowed: (origin: { branch_id: string | null; warehouse_id: string }) => Promise<boolean>
  ) {
    if (failed.has('warehouse_id') || failed.has('branch_id')) return false;
    const warehouse = await tx.warehouse.findFirst({
      where: { id: input.warehouse_id, merchant_id, status: 'active' },
      select: { id: true },
    });
    if (!warehouse) blocking.push(issue('warehouse_id', 'NOT_FOUND'));
    const branch =
      input.branch_id &&
      (await tx.branch.findFirst({
        where: { id: input.branch_id, merchant_id, status: 'ACTIVE' },
        select: { id: true },
      }));
    if (input.branch_id && !branch) blocking.push(issue('branch_id', 'NOT_FOUND'));
    if (!warehouse || (input.branch_id && !branch)) return false;
    if (!(await allowed({ branch_id: branch ? branch.id : null, warehouse_id: warehouse.id })))
      forbidden('SCOPE_FORBIDDEN', 'Bạn không được tạo đơn cho kho hoặc chi nhánh này');
    return true;
  }
}
