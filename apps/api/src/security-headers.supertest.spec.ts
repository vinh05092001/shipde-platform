import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { applySecurityHeaders, PRODUCTION_HSTS_HEADER } from './security-headers';

async function createApp(nodeEnv: string): Promise<NestExpressApplication> {
  const fixture = await Test.createTestingModule({}).compile();
  const app = fixture.createNestApplication<NestExpressApplication>();
  applySecurityHeaders(app, nodeEnv);
  app
    .getHttpAdapter()
    .get('/sec-headers-probe', (_req: unknown, res: any) => res.status(200).json({ ok: true }));
  await app.init();
  return app;
}

describe('HTTP security headers (FEAT-SEC-01 Slice C)', () => {
  describe('development environment', () => {
    let app: NestExpressApplication;

    before(async () => {
      app = await createApp('development');
    });

    after(() => app?.close());

    for (const [path, status] of [
      ['/sec-headers-probe', 200],
      ['/sec-headers-missing', 404],
    ] as const) {
      it(`sets defensive headers and omits X-Powered-By and HSTS on ${status}`, async () => {
        const res = await request(app.getHttpServer()).get(path).expect(status);
        assert.equal(res.headers['x-powered-by'], undefined);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['x-frame-options'], 'DENY');
        assert.equal(res.headers['referrer-policy'], 'no-referrer');
        assert.equal(res.headers['cross-origin-resource-policy'], 'same-site');
        assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
        assert.equal(res.headers['strict-transport-security'], undefined);
      });
    }
  });

  describe('production environment', () => {
    let app: NestExpressApplication;

    before(async () => {
      app = await createApp('production');
    });

    after(() => app?.close());

    it('adds Strict-Transport-Security in production', async () => {
      const res = await request(app.getHttpServer()).get('/sec-headers-probe').expect(200);
      assert.equal(res.headers['x-powered-by'], undefined);
      assert.equal(res.headers['strict-transport-security'], PRODUCTION_HSTS_HEADER);
    });
  });
});
