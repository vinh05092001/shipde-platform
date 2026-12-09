import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Controller, Get, HttpException, Post, Req, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import { validateConfig } from '@shipde/config';
import { CorrelationMiddleware } from '../correlation/correlation.middleware';
import { GlobalExceptionFilter } from '../errors/global-exception.filter';
import { PrismaService } from '../prisma/prisma.service';
import { createAccessLogMiddleware, shouldLog } from './access-log.middleware';
import type { ApiMetrics } from './api-metrics';
import { API_METRICS, MetricsServer, ObservabilityModule } from './observability.module';

const merchantId = '99e9dc50-161d-4220-a68a-b2d688dd733f';
const correlationId = '9828b32a-9505-4c95-9172-c380f155371e';

@Controller()
class ProbeController {
  @Post('orders/:id')
  order(@Req() req: Request & { merchantId?: string }) {
    req.merchantId = merchantId; // Set by the session guard on merchant routes.
    return {};
  }

  @Get('health/live')
  live() {
    return {};
  }

  @Get('boom/:id')
  boom(@Req() req: Request & { merchantId?: string }) {
    req.merchantId = merchantId;
    throw new HttpException({ error: { code: 'UNAVAILABLE', message: 'Unavailable' } }, 503);
  }

  @Post('api/v1/carrier-webhooks/:accountId')
  async webhook() {
    return metrics.registry.render();
  }
}

let metrics: ApiMetrics;
describe('API observability', () => {
  let app: INestApplication;
  const lines: string[] = [];
  before(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      imports: [ObservabilityModule],
    })
      .overrideProvider(PrismaService)
      .useValue({ $queryRaw: async () => [] })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    metrics = app.get(API_METRICS);
    app.use(new CorrelationMiddleware().use);
    app.use(
      createAccessLogMiddleware(metrics, (line) => {
        lines.push(line);
      })
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });
  beforeEach(() => {
    lines.length = 0;
  });
  after(() => app.close());

  it('records one redacted line and both HTTP series by matched template and status class', async () => {
    await request(app.getHttpServer())
      .post('/orders/path-canary?token=query-canary')
      .set('x-correlation-id', correlationId)
      .set('authorization', 'Bearer header-canary')
      .send({ name: 'body-canary' })
      .expect(201);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.message, 'http_request');
    assert.equal(entry.correlationId, correlationId);
    assert.ok(entry.metadata.duration_ms >= 0);
    assert.deepEqual(entry.metadata, {
      method: 'POST',
      route: '/orders/:id',
      status: 201,
      duration_ms: entry.metadata.duration_ms,
      merchantId,
    });
    const text = await metrics.registry.render();
    const series = '{method="POST",route="/orders/:id",status_class="2xx"} 1\n';
    assert.ok(text.includes('shipde_http_requests_total' + series));
    assert.ok(text.includes('shipde_http_request_duration_seconds_count' + series));
    assert.doesNotMatch(lines[0] + text, /canary/);
  });

  it('records early parser rejections and unknown paths with a bounded label', async () => {
    await request(app.getHttpServer())
      .post('/orders/path-canary?token=query-canary')
      .type('json')
      .send('{"secret":')
      .expect(400);
    await request(app.getHttpServer()).get('/unknown/path-canary?token=query-canary').expect(404);
    assert.deepEqual(
      lines.map((line) => JSON.parse(line).metadata.route),
      ['unmatched', 'unmatched']
    );
    assert.doesNotMatch(lines.join(''), /canary/);
    assert.ok(lines.every((line) => JSON.parse(line).correlationId));
  });

  it('logs canonical 5xx with the same safe correlation and merchant as the access line', async () => {
    const errors: string[] = [];
    const previous = console.error;
    try {
      console.error = (line) => errors.push(String(line));
      await request(app.getHttpServer())
        .get('/boom/path-canary?token=query-canary')
        .set('x-correlation-id', 'private-client-canary')
        .expect(503);
    } finally {
      console.error = previous;
    }
    assert.equal(errors.length, 1);
    const error = JSON.parse(errors[0]);
    assert.equal(error.metadata.route, '/boom/:id');
    assert.equal(error.metadata.merchantId, merchantId);
    assert.equal(error.metadata.status, 503);
    assert.match(error.correlationId, /^withheld:/);
    assert.equal(error.correlationId, JSON.parse(lines[0]).correlationId);
    assert.doesNotMatch(lines[0] + errors[0], /canary/);
  });

  it('counts health probes and suppresses successful probe logs', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    assert.equal(lines.length, 0);
    assert.equal(
      metrics.httpRequests.get({ method: 'GET', route: '/health/live', status_class: '2xx' }),
      1
    );
    assert.ok(shouldLog('/health/ready', 503));
  });

  it('samples the live webhook backlog while a delivery is open and after its response', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/carrier-webhooks/path-canary')
      .expect(201);
    assert.match(res.text, /^shipde_carrier_webhook_backlog 1$/m);
    assert.match(await metrics.registry.render(), /^shipde_carrier_webhook_backlog 0$/m);
  });

  it('disables the listener even in production unless a distinct valid port is configured', async () => {
    const env = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://localhost/test',
      REDIS_HOST: 'localhost',
      REDIS_PORT: '6379',
      S3_ENDPOINT: 'http://localhost',
      S3_REGION: 'test',
      S3_BUCKET: 'test',
      S3_ACCESS_KEY: 'test',
      S3_SECRET_KEY: 'test',
      AUTH_TOKEN_SECRET: 't'.repeat(32),
      MFA_ENCRYPTION_KEY: 'm'.repeat(32),
      AUDIT_IDENTIFIER_HMAC_KEY: 'a'.repeat(32),
      CARRIER_VAULT_KEY: 'c'.repeat(64),
    };
    const port = validateConfig(env).METRICS_PORT;
    assert.equal(port, undefined);
    const listener = app.get(MetricsServer);
    await listener.listen(port);
    assert.equal(listener.address, undefined);
    for (const invalid of ['9500x', '0', '65536', '3001']) {
      assert.throws(() => validateConfig({ ...env, METRICS_PORT: invalid }), /METRICS_PORT/);
    }
    assert.equal(validateConfig({ ...env, METRICS_PORT: '9464' }).METRICS_PORT, 9464);
  });

  it('serves Prometheus only on a separate loopback socket and closes it on shutdown', async () => {
    const listener = app.get(MetricsServer);
    await listener.listen(0); // OS-assigned ephemeral port for this test.
    assert.equal(listener.address?.host, '127.0.0.1');
    const url = 'http://127.0.0.1:' + listener.address?.port;
    await request(app.getHttpServer()).get('/metrics').expect(404);
    const scrape = await request(url).get('/metrics').expect(200);
    assert.match(scrape.headers['content-type'], /text\/plain; version=0\.0\.4/);
    assert.match(scrape.text, /# TYPE shipde_outbox_backlog gauge/);
    assert.match(scrape.text, /# TYPE shipde_tracking_poll_lag_seconds gauge/);
    await request(url).get('/orders/abc').expect(404);
    await listener.onApplicationShutdown();
    await assert.rejects(request(url).get('/metrics'));
  });
});
