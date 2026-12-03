import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { SavedListView, SavedListViewApplied } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { applySavedView, savedViewInput } from './saved-view-input';
import { viewNotFound, type SavedViewList } from './saved-view.policies';

/** D17: at most this many views per user and list. */
export const MAX_VIEWS_PER_LIST = 50;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

type ViewRow = {
  id: string;
  list_key: string;
  name: string;
  query: Prisma.JsonValue;
  columns: Prisma.JsonValue;
  created_at: Date;
};

function toView(row: ViewRow): SavedListView {
  return {
    id: row.id,
    list_key: row.list_key as SavedListView['list_key'],
    name: row.name,
    query: row.query as SavedListView['query'],
    columns: row.columns as string[],
    created_at: row.created_at.toISOString(),
  };
}

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của người dùng cửa hàng');
}

function conflict(message: string): never {
  throw new CanonicalApiException(409, 'CONFLICT', message);
}

/** D16: every saved view query is keyed by the session's shop and user, never by client input. */
function owner(actor: ActorContext) {
  if (!actor.merchantId || !actor.userId || actor.role === 'PLATFORM_ADMIN') forbidden();
  return { merchant_id: actor.merchantId, user_id: actor.userId };
}

/** FEAT-COM-02 A2: a user's own named views of a server-side list. */
@Injectable()
export class SavedViewsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** The caller's views of one list, newest first. Reads take no locks (D17). */
  async list(actor: ActorContext, list: SavedViewList) {
    const rows = await this.db.savedListView.findMany({
      where: { ...owner(actor), list_key: list.key },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: MAX_VIEWS_PER_LIST,
    });
    return rows.map(toView);
  }

  /** Apply: the stored query and columns must still pass the current policy (AC-COM-02-09). */
  async apply(actor: ActorContext, list: SavedViewList, id: string): Promise<SavedListViewApplied> {
    const scope = owner(actor);
    if (!UUID.test(id)) viewNotFound();
    const row = await this.db.savedListView.findFirst({
      where: { ...scope, list_key: list.key, id: id.toLowerCase() },
    });
    if (!row) viewNotFound();
    return { ...toView(row), ...applySavedView(row, list) };
  }

  /** The caller is checked before the body, so a platform session is 403 whatever it sends. */
  async create(actor: ActorContext, list: SavedViewList, body: unknown, cid: string) {
    const scope = owner(actor);
    const input = savedViewInput(body, list);
    try {
      return await this.db.$transaction(async (tx) => {
        await this.authorize(tx, actor);
        const count = await tx.savedListView.count({ where: { ...scope, list_key: list.key } });
        if (count >= MAX_VIEWS_PER_LIST) {
          conflict(`Mỗi danh sách chỉ lưu được tối đa ${MAX_VIEWS_PER_LIST} chế độ xem`);
        }
        const row = await tx.savedListView.create({
          data: { ...scope, list_key: list.key, ...input },
        });
        await this.audit(tx, scope, 'saved_list_view.created', list, row.id, cid);
        return toView(row);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        conflict('Đã có chế độ xem cùng tên cho danh sách này');
      }
      throw err;
    }
  }

  /** A view of another user or shop, a malformed id and a missing id are the same 404 (D16). */
  async remove(actor: ActorContext, list: SavedViewList, id: string, cid: string) {
    const scope = owner(actor);
    if (!UUID.test(id)) viewNotFound();
    await this.db.$transaction(async (tx) => {
      await this.authorize(tx, actor);
      const where = { ...scope, list_key: list.key, id: id.toLowerCase() };
      const { count } = await tx.savedListView.deleteMany({ where });
      if (count === 0) viewNotFound();
      await this.audit(tx, scope, 'saved_list_view.deleted', list, where.id, cid);
    });
  }

  /** Re-checks the session and locks the user row, serialising one user's writes (D17). */
  private async authorize(tx: Prisma.TransactionClient, actor: ActorContext) {
    const { actorSnapshot } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (actorSnapshot.role === 'PLATFORM_ADMIN') forbidden();
  }

  // D18: identifiers only; the name and query values stay out of the audit trail.
  private async audit(
    tx: Prisma.TransactionClient,
    scope: { merchant_id: string; user_id: string },
    action: string,
    list: SavedViewList,
    viewId: string,
    correlation_id: string
  ) {
    await tx.auditLog.create({
      data: {
        ...scope,
        actor: scope.user_id,
        action,
        entity_type: 'SavedListView',
        entity_id: viewId,
        new_value: { correlation_id, list_key: list.key, view_id: viewId },
      },
    });
  }
}
