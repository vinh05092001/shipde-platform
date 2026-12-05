import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode, type ExceptionAssignment } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import {
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService, isUserActiveStatus } from '../rbac/rbac.service';
import { assignmentInput, caseId } from './exception-task-input';
import { caseWritable, decide, type CaseState } from './exception-task-rules';

/** RBAC matrix "Track/view exceptions": the permission that takes on incident cases (D5). */
export const EXCEPTION_TASK_PERMISSION = CanonicalPermissionCode.SHIPMENT_TRACK_EXCEPTIONS;

type Tx = Prisma.TransactionClient;
type CaseRow = CaseState & {
  id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  updated_at: Date;
};
const CASE_FIELDS = {
  id: true,
  branch_id: true,
  warehouse_id: true,
  status: true,
  assigned_to: true,
  version: true,
  updated_at: true,
} as const;

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy ca ngoại lệ');
}

function conflict(code: string, message: string, extra?: Record<string, unknown>): never {
  throw new CanonicalApiException(409, code, message, false, 'RELOAD_CASE', undefined, undefined, {
    ...extra,
  });
}

function view(row: CaseRow): ExceptionAssignment {
  return {
    id: row.id,
    status: row.status,
    assigned_to: row.assigned_to,
    version: row.version,
    updated_at: row.updated_at.toISOString(),
  };
}

@Injectable()
export class ExceptionTasksService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Assigns (or acknowledges, when the assignee is the caller) one exception case (D2-D6). */
  async assign(actor: ActorContext, rawId: unknown, body: unknown, correlation_id: string) {
    const id = caseId(rawId);
    const data = await inScopeSnapshot(this.db, async (tx) => {
      // Locks the actor, re-checks its session and reads its permissions in this snapshot (D5).
      const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(EXCEPTION_TASK_PERMISSION))
        throw new CanonicalApiException(
          403,
          'FORBIDDEN_PERMISSION_REQUIRED',
          'Bạn không có quyền xử lý ca ngoại lệ'
        );
      const input = assignmentInput(body);
      const merchant_id = actorSnapshot.merchantId;
      if (!id) notFound();
      const row: CaseRow | null = await tx.exceptionCase.findFirst({
        where: { id, merchant_id, shipment: { merchant_id } },
        select: CASE_FIELDS,
      });
      if (!row) notFound();
      const scopes = await orderScopes(tx, actorSnapshot, permSet);
      const origin = await orderOrigin(tx, merchant_id, row);
      // A case the caller cannot read does not exist for them; one they read but may not change is 403.
      if (!orderInScope(scopes, origin)) notFound();
      if (!caseWritable(scopes, origin))
        throw new CanonicalApiException(
          403,
          'SCOPE_FORBIDDEN',
          'Bạn không được giao ca ngoại lệ của kho hoặc chi nhánh này'
        );
      const decision = decide(row, input);
      if (decision.kind === 'closed') conflict('CASE_CLOSED', 'Ca ngoại lệ đã kết thúc');
      if (decision.kind === 'unchanged') return view(row);
      if (decision.kind === 'stale')
        conflict('VERSION_CONFLICT', 'Ca ngoại lệ đã được người khác cập nhật', {
          current_version: decision.current_version,
        });
      await this.requireAssignee(tx, merchant_id, input.assignee_user_id, origin);
      const changed = await tx.exceptionCase.updateMany({
        where: { id: row.id, merchant_id, version: row.version },
        data: {
          status: decision.status,
          assigned_to: input.assignee_user_id,
          version: { increment: 1 },
        },
      });
      // Unreachable under RepeatableRead (a concurrent write aborts the snapshot), kept fail-closed.
      if (changed.count !== 1) conflict('VERSION_CONFLICT', 'Ca ngoại lệ vừa thay đổi');
      const after = await tx.exceptionCase.findFirst({
        where: { id: row.id, merchant_id },
        select: CASE_FIELDS,
      });
      if (!after) notFound();
      // Audit holds ids, states and versions only: no free text, no client correlation id (D6).
      await tx.auditLog.create({
        data: {
          merchant_id,
          user_id: actorSnapshot.userId,
          actor: actorSnapshot.userId,
          action: 'EXCEPTION_CASE_ASSIGN',
          entity_type: 'ExceptionCase',
          entity_id: row.id,
          old_value: { status: row.status, assigned_to: row.assigned_to, version: row.version },
          new_value: {
            status: after.status,
            assigned_to: after.assigned_to,
            version: after.version,
          },
        },
      });
      return view(after);
    });
    return { data, meta: { correlation_id } };
  }

  /**
   * D4: the assignee is an active user of this shop (never a platform operator) who holds the
   * exception permission and can read this case under the same scope rule as the caller.
   */
  private async requireAssignee(tx: Tx, merchant_id: string, userId: string, origin: OrderOrigin) {
    const user = await tx.user.findFirst({
      where: { id: userId, merchant_id },
      select: { role: true, custom_role_id: true, status: true },
    });
    const ineligible = () =>
      new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Người nhận không hợp lệ',
        false,
        undefined,
        [
          {
            field: 'assignee_user_id',
            code: 'ASSIGNEE_NOT_ELIGIBLE',
            message: 'Người nhận không thể xử lý ca này',
          },
        ]
      );
    if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN')
      throw ineligible();
    const assignee: ActorContext = {
      userId,
      merchantId: merchant_id,
      role: user.role,
      customRoleId: user.custom_role_id,
    };
    const perms = new Set(await this.rbac.getActorPermissions(assignee, tx));
    if (!perms.has(EXCEPTION_TASK_PERMISSION)) throw ineligible();
    if (!orderInScope(await orderScopes(tx, assignee, perms), origin)) throw ineligible();
  }
}
