import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { enableWebCors } from './cors';

const WEB = 'https://shop.example.test';

async function createApp(frontendUrl: string): Promise<INestApplication> {
  const fixture = await Test.createTestingModule({}).compile();
  const app = fixture.createNestApplication();
  enableWebCors(app, frontendUrl);
  for (const status of [200, 401, 403]) {
    app
      .getHttpAdapter()
      .get(`/cors-probe/${status}`, (_req: unknown, res: any) => res.status(status).json({}));
  }
  await app.init();
  return app;
}

const list = (value: string | undefined) => (value ?? '').split(',').filter(Boolean).sort();

describe('CORS for the web app (FEAT-COM-09)', () => {
  let app: INestApplication;

  before(async () => {
    // A path or trailing slash must not become part of the allowed origin
    app = await createApp(`${WEB}/app/`);
  });

  after(() => app?.close());

  const preflight = (origin: string, method = 'PATCH') =>
    request(app.getHttpServer())
      .options('/cors-probe/200')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', method)
      .set(
        'Access-Control-Request-Headers',
        'authorization,content-type,idempotency-key,x-correlation-id,x-shipde-session'
      );

  it('answers a preflight from the web origin with only the needed methods and headers', async () => {
    const res = await preflight(WEB).expect(204);
    assert.strictEqual(res.headers['access-control-allow-origin'], WEB);
    assert.deepStrictEqual(list(res.headers['access-control-allow-methods']), [
      'DELETE',
      'GET',
      'PATCH',
      'POST',
      'PUT',
    ]);
    assert.deepStrictEqual(list(res.headers['access-control-allow-headers']), [
      'Authorization',
      'Content-Type',
      'Idempotency-Key',
      'X-Correlation-Id',
      'X-ShipDe-Session',
    ]);
    assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
    assert.match(res.headers['vary'] ?? '', /Origin/);
  });

  // FEAT-CAS-04 Slice B: the finding case panel carries a case with a browser PUT
  it('allows a PUT preflight from the web origin', async () => {
    const res = await preflight(WEB, 'PUT').expect(204);
    assert.strictEqual(res.headers['access-control-allow-origin'], WEB);
    assert.ok(list(res.headers['access-control-allow-methods']).includes('PUT'));
  });

  for (const origin of [
    'https://other.example.test',
    `${WEB}.other.test`,
    `${WEB}:8443`,
    'http://shop.example.test',
    'null',
  ]) {
    it(`does not allow ${origin}`, async () => {
      const denied = await preflight(origin);
      assert.strictEqual(denied.headers['access-control-allow-origin'], undefined);
      const read = await request(app.getHttpServer()).get('/cors-probe/200').set('Origin', origin);
      assert.strictEqual(read.headers['access-control-allow-origin'], undefined);
    });
  }

  // Nest itself answers the 404
  for (const status of [200, 401, 403, 404]) {
    it(`lets the web app read a ${status} response and its correlation ID`, async () => {
      const res = await request(app.getHttpServer())
        .get(`/cors-probe/${status}`)
        .set('Origin', WEB)
        .expect(status);
      assert.strictEqual(res.headers['access-control-allow-origin'], WEB);
      assert.strictEqual(res.headers['access-control-expose-headers'], 'x-correlation-id');
      assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
    });
  }

  // Without the scheme check, `localhost:3000` would give the origin "null"
  for (const value of ['*', 'shop.example.test', 'localhost:3000', 'file:///app']) {
    it(`refuses FRONTEND_URL=${value}`, async () => {
      await assert.rejects(async () => {
        const bad = await createApp(value);
        await bad.close();
      }, /FRONTEND_URL must be an absolute http or https URL/);
    });
  }
});
