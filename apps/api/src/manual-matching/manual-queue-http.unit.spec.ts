import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { queueRoute } from './manual-queue-guard';
import { ManualQueueController } from './manual-queue.controller';
import { ManualQueueService } from './manual-queue.service';

const SHOP = '11111111-2222-4333-8444-000000000001';
const USER = '11111111-2222-4333-8444-000000000002';
const IMPORT = '11111111-2222-4333-8444-000000000003';
const QUEUE = `/api/v1/carrier-statements/imports/${IMPORT}/match-queue`;
const SECRET = 'Gọi 0901234567 xác nhận';
let app: NestExpressApplication;
let reads = 0;

type Probe = { headers: Record<string, string | undefined>; actorContext?: unknown };
const probe = (ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Probe>();

/**
 * The real reader chain (`applyBodyParsers`, global JSON parser included), the real controller and
 * filter; only the guards and the service are stand-ins. `x-test` picks the caller: `anon` (no
 * session, 401), `noperm` (a role without the permission, 403), `noshop` (no own shop, 403).
 */
before(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [ManualQueueController],
    providers: [
      {
        provide: ManualQueueService,
        useValue: {
          list: async (_actor: unknown, id: string) => (
            (reads += 1), { import_id: id, items: [], next_cursor: null }
          ),
        },
      },
    ],
  })
    .overrideGuard(RbacSeedGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(SessionGuard)
    .useValue({
      canActivate: (ctx: ExecutionContext) => {
        const req = probe(ctx);
        if (req.headers['x-test'] === 'anon') {
          throw new CanonicalApiException(401, 'UNAUTHENTICATED', 'Cần đăng nhập');
        }
        const merchantId = req.headers['x-test'] === 'noshop' ? null : SHOP;
        req.actorContext = { merchantId, userId: USER };
        return true;
      },
    })
    .overrideGuard(PermissionsGuard)
    .useValue({
      canActivate: (ctx: ExecutionContext) => {
        if (probe(ctx).headers['x-test'] !== 'noperm') return true;
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền');
      },
    })
    .compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
});

after(async () => {
  await app?.close();
});

const get = (caller: string, path: string, body?: string) => {
  const req = request(app.getHttpServer()).get(path).set('x-test', caller);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(body);
};

test('AC-MAT-03-09 401/403 come before a body, a bad id or a bad query', async () => {
  for (const path of [QUEUE, '/api/v1/carrier-statements/imports/%FF/match-queue?state=x']) {
    for (const body of [undefined, `{"reason":"${SECRET}"}`, '{']) {
      for (const [caller, status, code] of [
        ['anon', 401, 'UNAUTHENTICATED'],
        ['noperm', 403, 'FORBIDDEN'],
        ['noshop', 403, 'FORBIDDEN'],
      ] as const) {
        const res = await get(caller, path, body);
        assert.deepEqual([res.status, res.body.error?.code], [status, code], `${caller} ${path}`);
        assert.ok(!res.text.includes('0901234567'));
      }
    }
  }
  assert.equal(reads, 0);
});

test('AC-MAT-03-08 a body is refused after the path id, unread; a clean read is no-store', async () => {
  for (const body of [`{"reason":"${SECRET}"}`, '{', 'x'.repeat(20_000)]) {
    const res = await get('owner', QUEUE, body);
    assert.equal(res.status, 400);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.deepEqual(res.body.error.fields, [
      { field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' },
    ]);
    assert.ok(!res.text.includes('0901234567'));
  }
  for (const path of [
    '/api/v1/carrier-statements/imports/%FF/match-queue',
    '/api/v1/carrier-statements/imports/not-a-uuid/match-queue',
  ]) {
    const res = await get('owner', path, '{');
    assert.deepEqual([res.status, res.body.error.code], [404, 'RESOURCE_NOT_FOUND'], path);
  }
  assert.equal(reads, 0);
  const ok = await get('owner', `${QUEUE}?state=OPEN`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'private, no-store');
  assert.equal(ok.headers.etag, undefined);
  assert.equal(ok.body.data.import_id, IMPORT);
  assert.equal(reads, 1);
});

test('the guard rewrites only the queue route', () => {
  assert.equal(queueRoute(QUEUE), QUEUE);
  assert.equal(
    queueRoute('/api/v1/carrier-statements/imports/%FF/match-queue/?state=OPEN'),
    '/api/v1/carrier-statements/imports/invalid/match-queue/?state=OPEN'
  );
  assert.equal(queueRoute(`/api/v1/carrier-statements/imports/${IMPORT}/lines`), null);
});
