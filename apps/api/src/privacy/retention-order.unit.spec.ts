import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { enableWebCors } from '../cors';
import { RbacService } from '../rbac/rbac.service';
import { INACTIVITY_DAYS } from '../session/session.service';
import { type RetentionBodyRequest, registerRetentionBodyParser } from './retention-body-parser';
import { RetentionController } from './retention.controller';
import { RetentionService } from './retention.service';

const PATH = '/api/v1/privacy/retention-policies';
type Middleware = (req: unknown, res: unknown, next: () => void) => void;

/** Runs the route reader on a fake request; resolves once it calls `next` or answers itself. */
function readBody(method: string, contentType: string | undefined, chunks: string[]) {
  let middleware: Middleware | undefined;
  registerRetentionBodyParser({ use: (fn: Middleware) => void (middleware = fn) });
  const length = chunks.reduce((n, c) => n + Buffer.byteLength(c), 0);
  type CapturedBody = Pick<RetentionBodyRequest, 'retentionBodyProblem' | 'retentionRaw'>;
  const req: EventEmitter & CapturedBody = Object.assign(new EventEmitter(), {
    method,
    path: PATH,
    url: PATH,
    headers: {
      ...(contentType && { 'content-type': contentType }),
      ...(length && { 'content-length': String(length) }),
    },
    resume() {},
  });
  return new Promise<{ req: CapturedBody; answered?: number }>((resolve) => {
    const res = {
      writeHead: (status: number) => resolve({ req, answered: status }),
      end() {},
    };
    middleware!(req, res, () => resolve({ req }));
    for (const chunk of chunks) req.emit('data', Buffer.from(chunk));
    req.emit('end');
  });
}

function controllerWith(calls: string[]) {
  const service = {
    list: async () => {
      calls.push('list');
      return [];
    },
    set: async () => {
      calls.push('set');
      return {};
    },
  } as unknown as RetentionService;
  return new RetentionController(service);
}

const res = () => {
  const r = { setHeader: () => r, status: () => r, end: () => r };
  return r as never;
};

async function statusOf(call: () => Promise<unknown>) {
  try {
    await call();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return [err.getStatus(), err.code];
  }
  return [200, 'OK'];
}

const user = '11111111-1111-4111-8111-111111111111';
const shopA = '22222222-2222-4222-8222-222222222222';
const shopB = '33333333-3333-4333-8333-333333333333';
const body = '{"data_class":"EXPORT_FILES","retention_days":90}';
const actorContext = { userId: user, merchantId: shopA, sessionId: 'session-a' };

test('AC-SEC-01-05 a shopless or other-shop session never inherits the user current shop', async () => {
  const calls: string[] = [];
  const controller = controllerWith(calls);
  for (const merchantId of [null, undefined, shopB]) {
    const req = { merchantId, actorContext, body: JSON.parse(body), retentionRaw: body };
    assert.deepEqual(await statusOf(() => controller.list(req as never, res())), [
      403,
      'FORBIDDEN',
    ]);
    assert.deepEqual(await statusOf(() => controller.set(req as never, res())), [403, 'FORBIDDEN']);
  }
  assert.deepEqual(calls, []);
  const bound = { merchantId: shopA, actorContext, body: JSON.parse(body), retentionRaw: body };
  assert.deepEqual(await statusOf(() => controller.list(bound as never, res())), [200, 'OK']);
  assert.deepEqual(await statusOf(() => controller.set(bound as never, res())), [200, 'OK']);
  assert.deepEqual(calls, ['list', 'set']);
});

test('AC-SEC-01-05 the reader never answers a bad PUT body; 403 comes before 400 and 413', async () => {
  const malformed = await readBody('PUT', 'application/json', ['{"data_class":']);
  assert.equal(malformed.answered, undefined);
  assert.equal(malformed.req.retentionBodyProblem, 'invalid_json');
  const large = await readBody('PUT', 'application/json', [`{"x":"${'x'.repeat(2000)}"}`]);
  assert.equal(large.answered, undefined);
  assert.equal(large.req.retentionBodyProblem, 'too_large');
  const ok = await readBody('PUT', 'application/json', [body]);
  assert.equal(ok.req.retentionBodyProblem, undefined);
  assert.equal(ok.req.retentionRaw, body);

  const calls: string[] = [];
  const controller = controllerWith(calls);
  for (const [problem, status, code] of [
    ['invalid_json', 400, 'VALIDATION_ERROR'],
    ['too_large', 413, 'PAYLOAD_TOO_LARGE'],
  ] as const) {
    const shopless = { merchantId: null, actorContext, retentionBodyProblem: problem };
    assert.deepEqual(await statusOf(() => controller.set(shopless as never, res())), [
      403,
      'FORBIDDEN',
    ]);
    const bound = { merchantId: shopA, actorContext, retentionBodyProblem: problem };
    assert.deepEqual(await statusOf(() => controller.set(bound as never, res())), [status, code]);
  }
  assert.deepEqual(calls, []);
});

test('D7 a GET with malformed JSON gets the route canonical 400, never the global parser', async () => {
  const read = await readBody('GET', 'application/json', ['{"broken":']);
  assert.equal(read.answered, undefined);
  assert.equal(read.req.retentionBodyProblem, 'invalid_json');
  const ignored = await readBody('GET', 'text/plain', ['anything']);
  assert.equal(ignored.req.retentionBodyProblem, undefined);
  assert.equal((await readBody('GET', undefined, [])).req.retentionBodyProblem, undefined);
  const calls: string[] = [];
  const req = { merchantId: shopA, actorContext, retentionBodyProblem: 'invalid_json' };
  assert.deepEqual(await statusOf(() => controllerWith(calls).list(req as never, res())), [
    400,
    'VALIDATION_ERROR',
  ]);
  assert.deepEqual(calls, []);
});

test('D4 setting an unset class to null writes no row and no audit', async () => {
  const writes: string[] = [];
  const record = (name: string) => async () => {
    writes.push(name);
    return { id: 'row', retention_days: null, updated_by: user, updated_at: new Date() };
  };
  const tx = {
    $queryRaw: async () => [],
    deviceSession: { findFirst: async () => ({ id: actorContext.sessionId }) },
    retentionPolicy: {
      findUnique: async () => null,
      create: record('create'),
      update: record('update'),
    },
    auditLog: { create: record('audit') },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: async () => ({ permSet: new Set(['iam:shop_config']) }),
  } as unknown as RbacService;
  const service = new RetentionService(db as never, rbac);
  const policy = await service.set(
    actorContext as never,
    { data_class: 'EXPORT_FILES', retention_days: null },
    'corr'
  );
  assert.deepEqual(writes, []);
  assert.deepEqual(policy, {
    data_class: 'EXPORT_FILES',
    retention_days: null,
    updated_by: null,
    updated_at: null,
  });
});

test('D6 GET binds the session, user, custom grant and policies to the shop in one snapshot', async () => {
  const tx = {
    deviceSession: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.id, actorContext.sessionId);
        assert.equal(where.user_id, user);
        assert.equal(where.merchant_id, shopA);
        return { id: actorContext.sessionId };
      },
    },
    user: {
      findFirst: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { id: user, merchant_id: shopA });
        return { status: 'active', merchant_id: shopA, custom_role_id: 'role-a' };
      },
    },
    role: {
      findFirst: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { id: 'role-a', merchant_id: shopA });
        return { permissions: [{ permission: { code: 'iam:shop_view' } }] };
      },
    },
    retentionPolicy: {
      findMany: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { merchant_id: shopA });
        return [];
      },
    },
  };
  const db = {
    $transaction: (fn: (t: typeof tx) => unknown, options: unknown) => {
      assert.deepEqual(options, { isolationLevel: 'RepeatableRead' });
      return fn(tx);
    },
  };
  const service = new RetentionService(db as never, new RbacService(db as never));
  assert.equal((await service.list(actorContext)).length, 4);
});

test('D6 PUT rechecks session validity under the locks before touching policy or audit rows', async () => {
  const calls: string[] = [];
  const tx = {
    $queryRaw: async () => void calls.push('shop lock'),
    deviceSession: {
      findFirst: async ({
        where,
      }: {
        where: { expires_at: { gt: Date }; last_active_at: { gt: Date } };
      }) => {
        calls.push('session');
        const now = where.expires_at.gt;
        assert.deepEqual(where, {
          id: actorContext.sessionId,
          user_id: user,
          merchant_id: shopA,
          status: 'ACTIVE',
          is_revoked: false,
          revoked_at: null,
          expires_at: { gt: now },
          last_active_at: { gt: new Date(now.getTime() - INACTIVITY_DAYS * 86400000) },
        });
        return null;
      },
    },
  };
  const db = {
    $transaction: (fn: (t: typeof tx) => unknown, options: unknown) => {
      assert.deepEqual(options, { isolationLevel: 'ReadCommitted' });
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => {
      calls.push('authorize');
      return { permSet: new Set(['iam:shop_config']) };
    },
  };
  const service = new RetentionService(db as never, rbac as never);
  await assert.rejects(
    service.set(actorContext, { data_class: 'EXPORT_FILES', retention_days: 30 }, 'corr'),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 401 &&
      err.code === 'SESSION_INVALID' &&
      err.next_action === 'LOGIN'
  );
  assert.deepEqual(calls, ['shop lock', 'authorize', 'session']);
});

test('D6 PUT reads and updates the existing policy by merchant and data class', async () => {
  const whereKey = { merchant_id_data_class: { merchant_id: shopA, data_class: 'EXPORT_FILES' } };
  const row = { id: 'policy-a', retention_days: 90, updated_by: user, updated_at: new Date() };
  const tx = {
    $queryRaw: async () => [],
    deviceSession: { findFirst: async () => ({ id: actorContext.sessionId }) },
    retentionPolicy: {
      findUnique: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, whereKey);
        return row;
      },
      update: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, whereKey);
        return { ...row, retention_days: 30 };
      },
    },
    auditLog: { create: async () => ({}) },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set(['iam:shop_config']) }) };
  const service = new RetentionService(db as never, rbac as never);
  const result = await service.set(
    actorContext,
    { data_class: 'EXPORT_FILES', retention_days: 30 },
    'corr'
  );
  assert.equal(result.retention_days, 30);
});

test('CORS lets the web origin send the PUT', () => {
  let options: { methods?: string[] } = {};
  enableWebCors(
    {
      enableCors: (o: typeof options) => void (options = o),
      getHttpAdapter: () => ({ getInstance: () => ({ set: () => undefined }) }),
    } as unknown as INestApplication,
    'https://shop.example.test'
  );
  assert.ok(options.methods?.includes('PUT'));
});
