import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CarrierStatementLineMatch } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { sweepMissingStatementsAfterCommit } from '../missing-statements/missing-statement-sweep';
import { orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import {
  notFound,
  shipmentNotFound,
  UUID,
  type LinkInput,
  type UnlinkInput,
} from './manual-match-input';
import {
  assertMatchable,
  linkDecision,
  MATCH_PERMISSION,
  shipmentWritable,
  toMatch,
  type LineState,
} from './manual-match-rules';

export type MatchActor = ActorContext & { merchantId: string; userId: string };
type Tx = Prisma.TransactionClient;
type Result = { created: boolean; data: CarrierStatementLineMatch };
type WriteResult = Result & { changed: boolean };
type Authorized = { actor: ActorContext; perms: Set<string>; owner: boolean };

const ATTEMPTS = 3;

/** FEAT-MAT-03 A1: manual link and unlink of a carrier statement line, with reason and audit. */
@Injectable()
export class ManualMatchService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  link(actor: MatchActor, lineId: string, input: LinkInput, correlationId: string) {
    return this.write(actor, async (tx, auth) => {
      const line = await this.lockLine(tx, auth, lineId);
      assertMatchable(line);
      await this.findShipment(tx, auth, line.carrier_account_id, input.shipment_id);
      // D6/D7: lock the active link, if any; a concurrent change aborts the snapshot and retries.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id::text FROM carrier_statement_line_matches
        WHERE merchant_id = ${actor.merchantId}::uuid AND line_id = ${line.id}::uuid
          AND status = 'LINKED'
        FOR UPDATE`;
      const active = locked.length
        ? await tx.carrierStatementLineMatch.findFirstOrThrow({
            where: { id: locked[0].id, merchant_id: actor.merchantId },
          })
        : null;
      if (linkDecision(active, input.shipment_id) === 'REPLAY') {
        return { created: false, data: toMatch(active!, line), changed: false };
      }
      const row = await tx.carrierStatementLineMatch.create({
        data: {
          merchant_id: actor.merchantId,
          line_id: line.id,
          shipment_id: input.shipment_id,
          status: 'LINKED',
          link_reason: input.reason,
          linked_by: actor.userId,
        },
      });
      await this.audit(tx, actor, 'linked', row.id, line, row.shipment_id, correlationId);
      return { created: true, data: toMatch(row, line), changed: true };
    });
  }

  unlink(actor: MatchActor, matchId: string, input: UnlinkInput, correlationId: string) {
    return this.write(actor, async (tx, auth) => {
      const where = { id: matchId, merchant_id: actor.merchantId };
      const ref = await tx.carrierStatementLineMatch.findFirst({
        where,
        select: { line_id: true },
      });
      if (!ref) notFound();
      // Same lock order as link: the line first, then its match row.
      const line = await this.lockLine(tx, auth, ref.line_id);
      await tx.$queryRaw`
        SELECT id FROM carrier_statement_line_matches
        WHERE id = ${matchId}::uuid AND merchant_id = ${actor.merchantId}::uuid FOR UPDATE`;
      const match = await tx.carrierStatementLineMatch.findFirstOrThrow({ where });
      const shipment = await tx.shipment.findFirst({
        where: { id: match.shipment_id, merchant_id: actor.merchantId },
        select: { branch_id: true, warehouse_id: true },
      });
      if (!shipment || !(await this.writable(tx, auth, shipment))) notFound();
      // D7: unlinking an unlinked match replays the stored unlink.
      if (match.status === 'UNLINKED')
        return { created: false, data: toMatch(match, line), changed: false };
      // unlinked_at comes from the DB clock like linked_at (never the app clock), floored at
      // linked_at, so the CHECK unlinked_at >= linked_at cannot fail on clock skew.
      await tx.$executeRaw`
        UPDATE carrier_statement_line_matches
        SET status = 'UNLINKED', unlink_reason = ${input.reason},
            unlinked_by = ${actor.userId}::uuid,
            unlinked_at = GREATEST(clock_timestamp(), linked_at)
        WHERE id = ${match.id}::uuid AND merchant_id = ${actor.merchantId}::uuid`;
      const row = await tx.carrierStatementLineMatch.findFirstOrThrow({ where });
      await this.audit(tx, actor, 'unlinked', row.id, line, row.shipment_id, correlationId);
      return { created: false, data: toMatch(row, line), changed: true };
    });
  }

  /**
   * D7: one RepeatableRead transaction per attempt. The grant is re-read under the RBAC row locks
   * (user, role, role permissions) first. A serialization failure, deadlock or a concurrent link
   * (unique violation on the active-link index) retries with a fresh snapshot, then is 409.
   */
  private async write(
    actor: MatchActor,
    run: (tx: Tx, auth: Authorized) => Promise<WriteResult>
  ): Promise<Result> {
    let result: WriteResult;
    for (let attempt = 1; ; attempt++) {
      try {
        result = await this.db.$transaction(
          async (tx) => {
            const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, [
              MATCH_PERMISSION,
            ]);
            const owner = actorSnapshot.role === 'OWNER' && !actorSnapshot.customRoleId;
            return run(tx, { actor: actorSnapshot, perms: permSet, owner });
          },
          { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 }
        );
        break;
      } catch (err) {
        if (err instanceof CanonicalApiException) throw err;
        const raced =
          isDeadlockOrSerializationError(err) ||
          (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002');
        if (!raced) throw err;
        if (attempt >= ATTEMPTS) {
          throw new CanonicalApiException(
            409,
            'CONFLICT',
            'Dòng bảng kê vừa được thay đổi, hãy thử lại',
            true
          );
        }
      }
    }
    const { changed, created, data } = result;
    if (changed) {
      await sweepMissingStatementsAfterCommit(this.db, {
        merchant_id: actor.merchantId,
        carrier_account_id: data.carrier_account_id,
        shipment_id: data.shipment_id,
      });
    }
    return { created, data };
  }

  /**
   * Locks the line of the session shop and checks its carrier account against the carrier-account
   * read rule. Foreign, missing and out-of-scope lines are the same 404 (D3).
   */
  private async lockLine(tx: Tx, auth: Authorized, lineId: string): Promise<LineState> {
    const merchantId = auth.actor.merchantId!;
    const rows = await tx.$queryRaw<LineState[]>`
      SELECT l.id::text, l.import_id::text, l.status, i.status AS import_status,
             i.carrier_account_id::text
      FROM carrier_statement_import_lines l
      JOIN carrier_statement_imports i ON i.id = l.import_id AND i.merchant_id = l.merchant_id
      WHERE l.id = ${lineId}::uuid AND l.merchant_id = ${merchantId}::uuid
      FOR UPDATE OF l`;
    const line = rows[0];
    if (!line) notFound();
    const user = await tx.user.findFirst({
      where: { id: auth.actor.userId, merchant_id: merchantId },
      select: { store_scopes: true, warehouse_scopes: true, carrier_account_scopes: true },
    });
    if (!user) notFound();
    const account = await tx.carrierAccount.findFirst({
      where: {
        AND: [
          { id: line.carrier_account_id, merchant_id: merchantId },
          accountScope({ owner: auth.owner, ...user }),
        ],
      },
      select: { id: true },
    });
    if (!account) notFound();
    return line;
  }

  /** D3: a shipment of the same shop and carrier account, inside the caller's write scope. */
  private async findShipment(tx: Tx, auth: Authorized, accountId: string, shipmentId: string) {
    const shipment = await tx.shipment.findFirst({
      where: { id: shipmentId, merchant_id: auth.actor.merchantId, carrier_account_id: accountId },
      select: { branch_id: true, warehouse_id: true },
    });
    if (!shipment || !(await this.writable(tx, auth, shipment))) shipmentNotFound();
  }

  private async writable(
    tx: Tx,
    auth: Authorized,
    shipment: { branch_id: string | null; warehouse_id: string | null }
  ) {
    if (auth.owner) return true;
    const scopes = await orderScopes(tx, auth.actor, auth.perms);
    const origin = await orderOrigin(tx, auth.actor.merchantId!, shipment);
    return shipmentWritable(auth.owner, scopes, origin);
  }

  /** D9: one masked audit row per change; ids only, never the reason text. */
  private audit(
    tx: Tx,
    actor: MatchActor,
    action: 'linked' | 'unlinked',
    matchId: string,
    line: LineState,
    shipmentId: string,
    correlationId: string
  ) {
    return tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: `carrier_statement_line_match.${action}`,
        entity_type: 'carrier_statement_line_match',
        entity_id: matchId,
        old_value: action === 'unlinked' ? { status: 'LINKED' } : Prisma.DbNull,
        new_value: {
          status: action === 'linked' ? 'LINKED' : 'UNLINKED',
          line_id: line.id,
          import_id: line.import_id,
          carrier_account_id: line.carrier_account_id,
          shipment_id: shipmentId,
        },
        reason: UUID.test(correlationId) ? `correlation_id:${correlationId}` : null,
      },
    });
  }
}
