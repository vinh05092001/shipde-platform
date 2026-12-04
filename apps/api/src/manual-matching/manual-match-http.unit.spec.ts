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
import { ManualMatchController } from './manual-match.controller';
import { ManualMatchService } from './manual-match.service';

const SHOP = '11111111-2222-4333-8444-000000000001';
const USER = '11111111-2222-4333-8444-000000000002';
const LINE = '11111111-2222-4333-8444-000000000003';
const SHIPMENT = '11111111-2222-4333-8444-000000000004';
const SECRET = 'Gọi 0901234567 xác nhận';
let app: NestExpressApplication;
let writes = 0;

type Probe = { headers: Record<string, string | undefined>; actorContext?: unknown };
const probe = (ctx: ExecutionContext) => ctx.switchToHttp().getRequest<Probe>();

/**
 * The real reader chain (`applyBodyParsers`, global JSON parser included), the real controller and
 * filter; only the guards and the service are stand-ins. `x-test` picks the caller: `anon` (no
 * session, 401), `noperm` (a role without the permission, 403), `noshop` (no own shop, 403).
 */
before(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [ManualMatchController],
    providers: [
      {
        provide: ManualMatchService,
        useValue: {
          link: async () => ((writes += 1), { created: true, data: { id: LINE } }),
          unlink: async () => ((writes += 1), { data: { id: LINE } }),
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

const post = (caller: string, path: string, body: string) =>
  request(app.getHttpServer())
    .post(path)
    .set('Content-Type', 'application/json')
    .set('x-test', caller)
    .send(body);

const LINK = `/api/v1/carrier-statement-lines/${LINE}/matches`;
const UNLINK = `/api/v1/carrier-statement-line-matches/${LINE}/unlink`;
const BAD_BODIES: Array<[string, 400 | 413]> = [
  ['{', 400],
  [`{"reason":"abc","reason":"${SECRET}"}`, 400],
  [`{"reason":"${'x'.repeat(20_000)}"}`, 413],
];

test('AC-MAT-03-05 401/403 come before a malformed, duplicate-key or oversized body', async () => {
  for (const path of [LINK, UNLINK, '/api/v1/carrier-statement-lines/%FF/matches']) {
    for (const [body] of BAD_BODIES) {
      for (const [caller, status, code] of [
        ['anon', 401, 'UNAUTHENTICATED'],
        ['noperm', 403, 'FORBIDDEN'],
        ['noshop', 403, 'FORBIDDEN'],
      ] as const) {
        const res = await post(caller, path, body);
        assert.deepEqual([res.status, res.body.error?.code], [status, code], `${caller} ${path}`);
        assert.ok(!res.text.includes('0901234567'));
      }
    }
  }
  assert.equal(writes, 0);
});

test('AC-MAT-03-03 a body refusal is answered after the guards and the path id, never echoed', async () => {
  for (const path of [LINK, UNLINK]) {
    for (const [body, status] of BAD_BODIES) {
      const res = await post('owner', path, body);
      assert.equal(res.status, status, `${path} ${body.slice(0, 20)}`);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.deepEqual(res.body.error, {
        code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
        message: 'Nội dung yêu cầu không hợp lệ',
        retryable: false,
        fields: [{ field: 'body', code: status === 413 ? 'TOO_LONG' : 'INVALID_JSON' }],
      });
      assert.equal(typeof res.body.meta.correlation_id, 'string');
      assert.ok(!res.text.includes('0901234567'));
    }
  }
  // D2: the path id is judged before the body, so a bad id with a bad body is the canonical 404.
  const bad = await post('owner', '/api/v1/carrier-statement-lines/%FF/matches', '{');
  assert.deepEqual([bad.status, bad.body.error.code], [404, 'RESOURCE_NOT_FOUND']);
  const ok = await post('owner', LINK, JSON.stringify({ shipment_id: SHIPMENT, reason: 'abc' }));
  assert.equal(ok.status, 201);
  assert.equal(writes, 1);
});
