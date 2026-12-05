import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { ReturnEvidenceReadService } from './return-evidence-read.service';

const WAYBILL = 'GHN-RET-0009';
const SHA = 'a'.repeat(64);
const CORRELATION = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';

type Attachment = {
  id: string;
  merchant_id: string;
  status: string;
  warehouse_id: string | null;
  branch_id: string | null;
  file_name: string;
  storage_path: string;
};

/** Evaluates the subset of Prisma `where` the read uses: equality, `not`, `in`, `OR`, `AND`. */
function matches(row: Record<string, unknown>, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as any[]).every((part) => matches(row, part));
    if (key === 'OR') return (cond as any[]).some((part) => matches(row, part));
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('not' in cond) return row[key] !== cond.not;
      if ('in' in cond) return cond.in.includes(row[key]);
    }
    return row[key] === cond;
  });
}

function setup(
  opts: {
    perms?: string[];
    warehouseScopes?: string[];
    auditFails?: boolean;
    sessionEndsAfterGuard?: boolean;
  } = {}
) {
  const actor = {
    merchantId: randomUUID(),
    userId: randomUUID(),
    sessionId: randomUUID(),
  } as ActorContext;
  const returnId = randomUUID();
  const attachments = new Map<string, Attachment>();
  const evidence: any[] = [];
  const audits: any[] = [];
  const queries: any[] = [];
  const state = { returnWarehouse: 'wh-1' as string | null };
  const addEvidence = (
    over: Partial<Attachment> = {},
    at = Date.now(),
    returnRecordId = returnId
  ) => {
    const attachment: Attachment = {
      id: randomUUID(),
      merchant_id: actor.merchantId,
      status: 'ACTIVE',
      warehouse_id: 'wh-1',
      branch_id: 'br-1',
      file_name: 'damage-0912345678.png',
      storage_path: 'merchants/x/attachments/secret-key.png',
      ...over,
    };
    attachments.set(attachment.id, attachment);
    const row = {
      id: randomUUID(),
      merchant_id: attachment.merchant_id,
      return_record_id: returnRecordId,
      attachment_id: attachment.id,
      waybill: WAYBILL,
      actor_user_id: actor.userId,
      server_captured_at: new Date(at),
      checksum_sha256: SHA,
      file_size: 68n,
      mime_type: 'image/png',
    };
    evidence.push(row);
    return row;
  };
  const prisma: any = {
    deviceSession: {
      findFirst: async () => (opts.sessionEndsAfterGuard ? null : { id: actor.sessionId }),
    },
    user: {
      findFirst: async () => ({
        status: 'active',
        warehouse_scopes: opts.warehouseScopes ?? ['*'],
        store_scopes: ['*'],
      }),
    },
    returnRecord: {
      findFirst: async ({ where }: any) => {
        const id = where.id ?? where.OR?.find((o: any) => o.id)?.id;
        if (where.merchant_id !== actor.merchantId || id !== returnId) return null;
        return {
          id: returnId,
          return_warehouse_id: state.returnWarehouse,
          shipment: { branch_id: null },
        };
      },
    },
    warehouse: { findMany: async () => [] },
    branch: { findMany: async () => [] },
    returnDirectEvidence: {
      findMany: async ({ where, orderBy }: any) => {
        queries.push({ where, orderBy });
        const { attachment, ...own } = where;
        return evidence
          .filter((row) => matches(row, own))
          .filter((row) => {
            const file = attachments.get(row.attachment_id);
            return !!file && matches(file, attachment.is);
          })
          .sort((a, b) => a.server_captured_at - b.server_captured_at || (a.id < b.id ? -1 : 1));
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        if (opts.auditFails) throw new Error('db down');
        audits.push(data);
        return data;
      },
    },
  };
  prisma.extended = { $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma) };
  const rbac = { getActorPermissions: async () => opts.perms ?? ['shipment:receive_return'] };
  const service = new ReturnEvidenceReadService(prisma, rbac as never);
  const list = (id: string = returnId, corr = CORRELATION, who: ActorContext = actor) =>
    service.list(who, id, corr);
  return { actor, returnId, evidence, audits, queries, state, addEvidence, list };
}

const rejects = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

test('AC-RET-04-09 lists the capture fields in capture order and audits the read', async () => {
  const s = setup();
  const second = s.addEvidence({}, 2_000);
  const first = s.addEvidence({}, 1_000);
  const data = await s.list();
  assert.deepEqual(
    data.map((item) => item.id),
    [first.id, second.id]
  );
  assert.deepEqual(Object.keys(data[0]).sort(), [
    'actor_user_id',
    'attachment_id',
    'checksum_sha256',
    'file_size',
    'id',
    'mime_type',
    'return_id',
    'server_captured_at',
    'waybill',
  ]);
  assert.equal(data[0].waybill, WAYBILL);
  assert.equal(data[0].file_size, 68);
  const text = JSON.stringify(data);
  assert.ok(!text.includes('damage-0912345678') && !text.includes('secret-key'));
  assert.equal(s.audits.length, 1);
  const [audit] = s.audits;
  assert.equal(audit.action, 'RETURN_EVIDENCE_VIEWED');
  assert.equal(audit.entity_id, s.returnId);
  assert.deepEqual(audit.new_value, {
    evidence_ids: [first.id, second.id],
    count: 2,
    correlation_id: CORRELATION,
  });
  assert.ok(!JSON.stringify(audit).includes(WAYBILL));
  assert.ok(!JSON.stringify(audit).includes(SHA));
});

test('AC-RET-04-09 an empty list is still an audited read', async () => {
  const s = setup();
  assert.deepEqual(await s.list(), []);
  assert.equal(s.audits[0].new_value.count, 0);
});

test('AC-RET-04-10 permission 403 before 404; one 404 for bad ids; scope 403; no audit', async () => {
  const none = setup({ perms: ['order:view_create'] });
  await assert.rejects(none.list('not-a-uuid'), rejects(403, 'FORBIDDEN'));
  const s = setup();
  for (const id of ['invalid', ` ${s.returnId}`, `${s.returnId} `, randomUUID()])
    await assert.rejects(s.list(id), rejects(404, 'RETURN_NOT_FOUND'));
  const other = {
    merchantId: randomUUID(),
    userId: s.actor.userId,
    sessionId: randomUUID(),
  } as ActorContext;
  await assert.rejects(s.list(s.returnId, CORRELATION, other), rejects(404, 'RETURN_NOT_FOUND'));
  const scoped = setup({ warehouseScopes: ['wh-2'] });
  scoped.addEvidence();
  await assert.rejects(scoped.list(), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.equal(none.audits.length + s.audits.length + scoped.audits.length, 0);
});

test('AC-RET-04-11 omits other returns, other shops, out-of-grant and deleted attachments', async () => {
  const s = setup({ warehouseScopes: ['wh-1'] });
  const kept = s.addEvidence();
  s.addEvidence({}, Date.now(), randomUUID());
  s.addEvidence({ merchant_id: randomUUID() });
  s.addEvidence({ warehouse_id: 'wh-2' });
  s.addEvidence({ status: 'DELETED' });
  const data = await s.list();
  assert.deepEqual(
    data.map((item) => item.id),
    [kept.id]
  );
  const [{ where }] = s.queries;
  assert.equal(where.merchant_id, s.actor.merchantId);
  assert.equal(where.return_record_id, s.returnId);
  assert.equal(where.attachment.is.merchant_id, s.actor.merchantId);
  assert.deepEqual(s.audits[0].new_value.evidence_ids, [kept.id]);
});

test('AC-RET-04-12 a failed audit write is a retryable 503 with no data', async () => {
  const s = setup({ auditFails: true });
  s.addEvidence();
  await assert.rejects(s.list(), (e) => {
    assert.ok(rejects(503, 'SERVICE_UNAVAILABLE')(e));
    assert.equal((e as CanonicalApiException).retryable, true);
    assert.ok(!JSON.stringify((e as CanonicalApiException).getResponse()).includes(WAYBILL));
    return true;
  });
});

test('AC-RET-04-12 a non-UUID correlation id is stored as null with a fixed reason', async () => {
  const s = setup();
  await s.list(s.returnId, 'phone-0912345678');
  const [audit] = s.audits;
  assert.equal(audit.new_value.correlation_id, null);
  assert.equal(audit.reason, 'Viewed return direct evidence');
  assert.ok(!JSON.stringify(audit).includes('0912345678'));
});

test('AC-RET-04-10 a session that ends before the read is denied before evidence or audit', async () => {
  const s = setup({ sessionEndsAfterGuard: true });
  s.addEvidence();
  await assert.rejects(s.list(), rejects(401, 'SESSION_INVALID'));
  assert.equal(s.queries.length, 0);
  assert.equal(s.audits.length, 0);
});
