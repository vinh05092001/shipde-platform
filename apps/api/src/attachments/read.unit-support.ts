import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { AttachmentReadService } from './attachment-read.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { png } from './upload.unit-support';

type Row = Record<string, any>;

// Just enough of Prisma's filter semantics for the attachment read predicates.
export function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return value.every((w: Row) => matches(row, w));
    if (key === 'OR') return value.some((w: Row) => matches(row, w));
    if (value === null) return row[key] === null;
    if (typeof value === 'object' && 'in' in value)
      return value.mode === 'insensitive'
        ? value.in.some((v: string) => v.toLowerCase() === String(row[key]).toLowerCase())
        : value.in.includes(row[key]);
    if (typeof value === 'object' && 'not' in value) return row[key] !== value.not;
    return row[key] === value;
  });
}

export function readFixture() {
  const actor = {
    merchantId: randomUUID(),
    userId: randomUUID(),
    sessionId: randomUUID(),
  } as ActorContext;
  const scopes = { warehouse_scopes: ['*'], store_scopes: ['*'] };
  const rows: Row[] = [];
  const audits: Row[] = [];
  const objects = new Map<string, Buffer>();
  const returnRecord = { id: randomUUID(), tracking_code: 'TRK-1' };
  const add = (changes: Row = {}, merchant = actor.merchantId) => {
    const id = randomUUID();
    const row = {
      id,
      merchant_id: merchant,
      file_name: 'proof.png',
      file_size: BigInt(png.length),
      mime_type: 'image/png',
      checksum_sha256: createHash('sha256').update(png).digest('hex'),
      storage_key: `merchants/${merchant}/attachments/${id}/proof.png`,
      storage_bucket: 'test',
      entity_type: 'RETURN',
      entity_id: returnRecord.id,
      warehouse_id: 'wh-a',
      branch_id: null,
      uploaded_by: actor.userId,
      status: 'ACTIVE',
      retention_days: 90,
      expires_at: null,
      metadata: { scan_status: 'HEURISTIC_PASSED', scan_clearance: false },
      created_at: new Date(Date.now() + rows.length),
      updated_at: new Date(),
      ...changes,
    };
    rows.push(row);
    objects.set(row.storage_key, png);
    return row;
  };
  const storage = {
    readPrivateObject: async (key: string, maxBytes: number) => {
      const bytes = objects.get(key);
      return bytes && bytes.length <= maxBytes ? bytes : null;
    },
  };
  // Reads exist only on the RepeatableRead client: a read outside the snapshot fails the test.
  const tx = {
    deviceSession: {
      findFirst: async ({ where }: Row) =>
        where.id === actor.sessionId &&
        where.user_id === actor.userId &&
        where.merchant_id === actor.merchantId
          ? { id: actor.sessionId }
          : null,
    },
    user: { findFirst: async () => ({ status: 'active', ...scopes }) },
    returnRecord: {
      findFirst: async ({ where }: Row) =>
        where.merchant_id === actor.merchantId &&
        where.OR.some((o: Row) => o.id === returnRecord.id || o.tracking_code === 'TRK-1')
          ? returnRecord
          : null,
    },
    attachment: {
      findFirst: async ({ where }: Row) => rows.find((r) => matches(r, where)) ?? null,
      count: async ({ where }: Row) => rows.filter((r) => matches(r, where)).length,
      findMany: async ({ where, orderBy, skip, take }: Row) =>
        rows
          .filter((r) => matches(r, where))
          .sort((a, b) => (orderBy[0].created_at === 'desc' ? b.created_at - a.created_at : 0))
          .slice(skip, skip + take),
    },
  };
  const releaseTx = {
    $queryRaw: async (_sql: TemplateStringsArray, id: string, merchant_id: string) => {
      const row = rows.find((candidate) =>
        matches(candidate, { id, merchant_id, entity_type: 'RETURN', status: 'ACTIVE' })
      );
      return row && !row.deleted_at ? [{ metadata: row.metadata }] : [];
    },
    auditLog: {
      create: async ({ data }: Row) => {
        audits.push(data);
        return data;
      },
    },
  };
  const prisma = {
    $transaction: async (fn: (client: typeof tx | typeof releaseTx) => unknown, options?: Row) => {
      if (options?.isolationLevel === 'ReadCommitted') return fn(releaseTx);
      assert.equal(options?.isolationLevel, 'RepeatableRead');
      return fn(tx);
    },
  };
  const service = new AttachmentReadService(
    prisma as never,
    storage as never,
    {
      getActorPermissions: async (_actor: ActorContext, client: unknown) => {
        assert.equal(client, tx, 'permissions are read in the same snapshot as the scopes');
        return ['shipment:receive_return'];
      },
    } as never,
    { S3_BUCKET: 'test' }
  );
  return { actor, scopes, rows, audits, objects, storage, add, service, returnRecord };
}
