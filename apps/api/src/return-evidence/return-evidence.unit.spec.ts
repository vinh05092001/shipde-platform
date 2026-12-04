import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AttachmentsService } from '../attachments/attachments.service';
import {
  ATTACHMENT_COLUMNS,
  checksum,
  fixture,
  png,
  UPLOAD_CORRELATION,
} from '../attachments/upload.unit-support';
import { CanonicalApiException } from '../auth/auth.service';
import { ReturnEvidenceService } from './return-evidence.service';

const WAYBILL = 'GHN-RET-0001';
const media = {
  file_name: 'damage.png',
  mime_type: 'image/png',
  content_base64: png.toString('base64'),
};

function setup(perms = ['shipment:receive_return']) {
  const f = fixture();
  const returnId = randomUUID();
  const evidence: any[] = [];
  const state = { lockedPerms: perms, scopes: ['*'] };
  const prisma = f.prisma as any;
  prisma.returnRecord.findFirst = async ({ where }: any) =>
    where.merchant_id === f.actor.merchantId &&
    (where.id === returnId || where.OR?.some((o: any) => o.id === returnId))
      ? {
          id: returnId,
          tracking_code: WAYBILL,
          return_warehouse_id: 'warehouse',
          shipment: { branch_id: 'branch' },
        }
      : null;
  prisma.user.findFirst = async () => ({
    status: 'active',
    warehouse_scopes: state.scopes,
    store_scopes: ['*'],
  });
  prisma.returnDirectEvidence = {
    create: async ({ data }: any) => {
      const row = { id: randomUUID(), server_captured_at: new Date(), ...data };
      evidence.push(row);
      return row;
    },
    findFirst: async ({ where }: any) =>
      evidence.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
  };
  const rbac = {
    getActorPermissions: async () => perms,
    lockAndAuthorizeActor: async () => ({ permSet: new Set(state.lockedPerms) }),
  };
  const config = { S3_BUCKET: 'test', ATTACHMENT_DEFAULT_RETENTION_DAYS: 90 };
  const attachments = new AttachmentsService(
    prisma,
    f.storage as never,
    config as never,
    rbac as never
  );
  const service = new ReturnEvidenceService(prisma, rbac as never, attachments, {
    MAX_ATTACHMENT_SIZE_BYTES: 1024 * 1024,
  } as never);
  const capture = (
    body: unknown = media,
    key?: string,
    id: string = returnId,
    corr = UPLOAD_CORRELATION
  ) => service.capture(f.actor, id, body, '127.0.0.1', corr, key);
  return { ...f, returnId, evidence, state, capture, attachments };
}

const rejects = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

test('AC-RET-04-01 captures the original PNG with server waybill, actor, time and SHA-256', async () => {
  const s = setup();
  const before = Date.now();
  const data = await s.capture({ ...media, checksum_sha256: checksum });
  assert.equal(data.return_id, s.returnId);
  assert.equal(data.waybill, WAYBILL);
  assert.equal(data.actor_user_id, s.actor.userId);
  assert.equal(data.checksum_sha256, checksum);
  assert.equal(data.file_size, png.length);
  assert.equal(data.mime_type, 'image/png');
  assert.ok(Date.parse(data.server_captured_at) >= before - 1000);
  // The stored object is the submitted bytes, unchanged, under the linked attachment.
  const [key] = [...s.objects.keys()];
  assert.ok(key.includes(`/attachments/${data.attachment_id}/`));
  assert.deepEqual(s.objects.get(key), png);
  assert.equal(s.evidence.length, 1);
  const audit = s.audits.find((a) => a.action === 'RETURN_EVIDENCE_CAPTURED');
  assert.equal(audit.entity_id, s.returnId);
  assert.equal(audit.new_value.evidence_id, data.id);
  assert.equal(audit.new_value.correlation_id, UPLOAD_CORRELATION);
  assert.ok(!JSON.stringify(audit).includes(WAYBILL));
});

test('AC-RET-04-02 refuses server-owned fields, other media and a wrong checksum before storing', async () => {
  const s = setup();
  for (const extra of [
    { waybill: 'X' },
    { server_captured_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'x' },
  ]) {
    await assert.rejects(s.capture({ ...media, ...extra }), (e) => {
      assert.ok(rejects(400, 'VALIDATION_ERROR')(e));
      assert.equal((e as CanonicalApiException).fields?.[0]?.code, 'UNKNOWN_FIELD');
      return true;
    });
  }
  await assert.rejects(s.capture({ ...media, mime_type: '0912345678' }), (e) => {
    assert.ok(rejects(400, 'INVALID_FILE_TYPE')(e));
    assert.ok(!JSON.stringify((e as CanonicalApiException).getResponse()).includes('0912345678'));
    return true;
  });
  await assert.rejects(s.capture({ ...media, file_name: 1 }), rejects(400, 'VALIDATION_ERROR'));
  await assert.rejects(
    s.capture({ ...media, checksum_sha256: '0'.repeat(64) }),
    rejects(400, 'CHECKSUM_MISMATCH')
  );
  assert.deepEqual(s.counts(), [0, 0, 0, 0]);
  assert.equal(s.evidence.length, 0);
});

test('AC-RET-04-03 denies before lookup, then hides unknown, malformed and foreign returns', async () => {
  const none = setup([]);
  await assert.rejects(none.capture(media, undefined, '%FF'), rejects(403, 'FORBIDDEN'));
  const s = setup();
  for (const id of ['invalid', randomUUID()])
    await assert.rejects(s.capture(media, undefined, id), rejects(404, 'RETURN_NOT_FOUND'));
  // Unknown return beats a bad body: nothing about the body is reported.
  await assert.rejects(s.capture({}, undefined, randomUUID()), rejects(404, 'RETURN_NOT_FOUND'));
  s.state.scopes = [];
  await assert.rejects(s.capture(), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.deepEqual(s.counts(), [0, 0, 0, 0]);
});

test('AC-RET-04-04 re-authorizes at commit: a revoked grant or scope rolls back the stored object', async () => {
  for (const change of ['grant', 'scope'] as const) {
    const s = setup();
    s.storage.putObject = async (key: string, bytes: Buffer) => {
      s.objects.set(key, bytes);
      if (change === 'grant') s.state.lockedPerms = [];
      else s.state.scopes = ['another-warehouse'];
    };
    await assert.rejects(
      s.capture(),
      rejects(403, change === 'grant' ? 'FORBIDDEN' : 'SCOPE_FORBIDDEN')
    );
    assert.equal(s.objects.size, 0);
    assert.equal(s.evidence.length, 0);
    assert.equal(s.intents[0].status, 'DONE');
  }
});

test('AC-RET-04-05 a keyed replay returns the same evidence; a key from a plain upload conflicts', async () => {
  const s = setup();
  const first = await s.capture(media, 'evidence-key');
  assert.deepEqual(await s.capture(media, 'evidence-key'), first);
  assert.equal(s.evidence.length, 1);
  await assert.rejects(
    s.capture({ ...media, file_name: 'other.png' }, 'evidence-key'),
    rejects(409, 'IDEMPOTENCY_CONFLICT')
  );
  const dto = { ...media, entity_type: 'RETURN', entity_id: s.returnId };
  await s.attachments.uploadAttachment(
    s.actor,
    dto,
    png,
    '127.0.0.1',
    UPLOAD_CORRELATION,
    'plain-key'
  );
  await assert.rejects(s.capture(media, 'plain-key'), rejects(409, 'IDEMPOTENCY_CONFLICT'));
  assert.equal(s.evidence.length, 1);
});

test('AC-RET-04-06 audit keeps a correlation id only when it is a UUID', async () => {
  const s = setup();
  const data = await s.capture(media, undefined, undefined, 'phone-0912345678');
  const audit = s.audits.find((a) => a.action === 'RETURN_EVIDENCE_CAPTURED');
  assert.equal(audit.new_value.correlation_id, null);
  assert.equal(audit.reason, `Captured return evidence ${data.id}`);
  assert.ok(!JSON.stringify(s.audits).includes('0912345678'));
  // The upload reservation (attachment_orphan_cleanups) follows the same UUID-only rule (P1 r5).
  assert.equal(s.intents.length, 1);
  assert.equal(s.intents[0].correlation_id, null);
  assert.ok(!JSON.stringify(s.intents).includes('0912345678'));
  // A UUID correlation is kept on the reservation.
  const kept = setup();
  await kept.capture();
  assert.equal(kept.intents[0].correlation_id, UPLOAD_CORRELATION);
});

test('COM-06 uploads keep their own correlation handling for the reservation', async () => {
  const s = setup();
  const dto = { ...media, entity_type: 'RETURN', entity_id: s.returnId };
  await s.attachments.uploadAttachment(s.actor, dto, png, '127.0.0.1', 'req-abc12345');
  assert.equal(s.intents[0].correlation_id, 'req-abc12345');
});

/** Return A (the path ID) plus return B whose tracking code may collide with A's UUID. */
function collision(
  s: ReturnType<typeof setup>,
  a: { warehouse: string },
  b: { tracking: string; warehouse: string }
) {
  const rows = () => [
    { id: 'b-return', tracking_code: b.tracking, return_warehouse_id: b.warehouse },
    { id: s.returnId, tracking_code: WAYBILL, return_warehouse_id: a.warehouse },
  ];
  (s.prisma as any).returnRecord.findFirst = async ({ where }: any) => {
    if (where.merchant_id !== s.actor.merchantId) return null;
    const row = rows().find(
      (r) =>
        where.id === r.id ||
        where.OR?.some((o: any) => o.id === r.id || o.tracking_code === r.tracking_code)
    );
    return row ? { ...row, shipment: { branch_id: 'branch' } } : null;
  };
}

test('AC-RET-04-03 a tracking code equal to the path ID cannot authorize another return', async () => {
  const s = setup();
  s.state.scopes = ['in-scope'];
  // B is in scope and its tracking code is A's UUID; A itself is outside the actor's scope.
  collision(s, { warehouse: 'out-of-scope' }, { tracking: s.returnId, warehouse: 'in-scope' });
  await assert.rejects(s.capture(), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.equal(s.evidence.length, 0);
  assert.deepEqual(s.counts(), [0, 0, 0, 0]);
});

test('AC-RET-04-04 the commit re-check authorizes the exact return it writes', async () => {
  const s = setup();
  s.state.scopes = ['in-scope'];
  const a = { warehouse: 'in-scope' };
  const b = { tracking: 'GHN-OTHER', warehouse: 'elsewhere' };
  collision(s, a, b);
  s.storage.putObject = async (key: string, bytes: Buffer) => {
    s.objects.set(key, bytes);
    // During the upload A leaves the scope and B takes A's UUID as its tracking code.
    a.warehouse = 'out-of-scope';
    b.tracking = s.returnId;
    b.warehouse = 'in-scope';
  };
  await assert.rejects(s.capture(), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.equal(s.evidence.length, 0);
  assert.equal(s.objects.size, 0);
});

test('AC-RET-04-01 the attachment create data holds only Attachment columns for the exact return', async () => {
  const s = setup();
  const data = await s.capture();
  assert.equal(s.createData.length, 1);
  const written = s.createData[0];
  assert.deepEqual(
    Object.keys(written).filter((k) => !ATTACHMENT_COLUMNS.includes(k)),
    []
  );
  assert.equal(written.id, data.attachment_id);
  assert.equal(written.entity_type, 'RETURN');
  assert.equal(written.entity_id, s.returnId);
  assert.equal(written.warehouse_id, 'warehouse');
  assert.equal(written.branch_id, 'branch');
  assert.ok(!('return_id' in written));
});

test('AC-RET-04-03 an out-of-scope return whose tracking code is the path ID cannot block capture', async () => {
  const s = setup();
  s.state.scopes = ['in-scope'];
  // A (the path ID) is in scope; out-of-scope B carries A's UUID as its tracking code and is
  // listed first, so any ID-or-tracking-code lookup in the upload path would pick B and 403.
  collision(s, { warehouse: 'in-scope' }, { tracking: s.returnId, warehouse: 'out-of-scope' });
  const data = await s.capture();
  assert.equal(data.return_id, s.returnId);
  assert.equal(s.evidence.length, 1);
  assert.equal(s.createData[0].warehouse_id, 'in-scope');
  assert.equal(s.objects.size, 1);
});

test('AC-RET-04-03 a whitespace-padded return ID is not found and never reaches the database', async () => {
  const s = setup();
  const prisma = s.prisma as any;
  const lookup = prisma.returnRecord.findFirst;
  // Prisma rejects a malformed UUID with an error (a 500), so the ID must be refused first.
  prisma.returnRecord.findFirst = async (args: any) => {
    const id = args.where.id ?? args.where.OR?.find((o: any) => o.id)?.id;
    if (id !== undefined && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
      throw new Error('malformed UUID sent to the database');
    return lookup(args);
  };
  for (const id of [` ${s.returnId}`, `${s.returnId}\n`, `\t${s.returnId}`, `${s.returnId} `])
    await assert.rejects(s.capture(media, undefined, id), rejects(404, 'RETURN_NOT_FOUND'));
  assert.deepEqual(s.counts(), [0, 0, 0, 0]);
});

test('AC-RET-04-02 only the exact media type is accepted and only the canonical one is stored', async () => {
  const s = setup();
  const types: string[] = [];
  const put = s.storage.putObject;
  // S3 refuses a Content-Type that is not a valid header value (a 503 to the client).
  (s.storage as any).putObject = async (key: string, bytes: Buffer, type: string) => {
    types.push(type);
    if (/[\s]/.test(type)) throw new Error('invalid Content-Type header');
    return put(key, bytes);
  };
  for (const mime_type of ['image/png\n', ' image/png', 'image/png\t', 'IMAGE/PNG ', 'Image/Png'])
    await assert.rejects(s.capture({ ...media, mime_type }), rejects(400, 'INVALID_FILE_TYPE'));
  for (const checksum_sha256 of [` ${checksum}`, `${checksum}\n`])
    await assert.rejects(
      s.capture({ ...media, checksum_sha256 }),
      rejects(400, 'VALIDATION_ERROR')
    );
  assert.deepEqual(types, []);
  assert.deepEqual(s.counts(), [0, 0, 0, 0]);
  await s.capture({ ...media, checksum_sha256: checksum });
  assert.deepEqual(types, ['image/png']);
});
