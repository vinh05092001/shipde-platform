import type { ReturnIssueLookup } from '@shipde/contracts';
import { returnScopes } from '../attachments/return-scope';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { authorizeReturnRow } from './return-issue-access';
import { returnNotFound } from './return-issue-input';

/** The RET-02 waybill rule: visible ASCII, no spaces, at most 128 characters (D18). */
const WAYBILL = /^[\x21-\x7E]{1,128}$/;
/** A key shaped like a field name is reported as itself; any other text could carry data. */
const KEY_NAME = /^[a-z_][a-z\d_]{0,63}$/;

// Field names only: the submitted value never enters an error body.
function invalid(field: string, code: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Mã vận đơn tra cứu không hợp lệ.',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này.' }]
  );
}

/**
 * D18: the query is exactly one `waybill`. A repeated key arrives as an array and a bracketed key
 * as an object, so both fail the string check. Matched upper-case, the form shipments store.
 */
export function lookupWaybill(query: unknown): string {
  const q = (query ?? {}) as Record<string, unknown>;
  if (typeof q !== 'object' || Array.isArray(q)) invalid('query', 'INVALID_TYPE');
  const unknown = Object.keys(q).find((key) => key !== 'waybill');
  if (unknown !== undefined) invalid(KEY_NAME.test(unknown) ? unknown : 'query', 'UNKNOWN_FIELD');
  if (!Object.hasOwn(q, 'waybill')) invalid('waybill', 'REQUIRED');
  const waybill = q.waybill;
  if (typeof waybill !== 'string' || !WAYBILL.test(waybill)) invalid('waybill', 'INVALID_VALUE');
  return waybill.toUpperCase();
}

/**
 * FEAT-RET-06 B2 (D18, D19): the session shop's return for one waybill. Permission 403 first, then
 * the query 400, then one 404 for an unknown or other-shop waybill or a shipment without a return
 * record, then the exact-row scope 403. Reads only.
 */
export async function lookupReturnForIssue(
  prisma: PrismaService,
  rbac: RbacService,
  actor: ActorContext,
  query: unknown
): Promise<ReturnIssueLookup> {
  const scopes = await returnScopes(prisma, rbac, actor);
  const waybill = lookupWaybill(query);
  const merchantId = actor.merchantId;
  // merchant_id + tracking_code is unique on shipments and shipment_id on return records.
  const found = await prisma.returnRecord.findFirst({
    where: {
      merchant_id: merchantId,
      shipment: { merchant_id: merchantId, tracking_code: waybill },
    },
    select: { id: true, received_at: true, shipment: { select: { tracking_code: true } } },
  });
  if (!found) throw returnNotFound();
  await authorizeReturnRow(prisma, actor, scopes, found.id);
  return {
    return_id: found.id,
    waybill: found.shipment.tracking_code,
    received_at: found.received_at?.toISOString() ?? null,
  };
}
