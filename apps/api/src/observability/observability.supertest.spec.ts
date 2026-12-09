import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Body, Controller, Get, Module, Param, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CorrelationMiddleware } from '../correlation/correlation.middleware';
import { PrismaService } from '../prisma/prisma.service';
import { createAccessLogMiddleware, formatAccessLog, shouldLog } from './access-log.middleware';
import { createApiMetrics } from './api-metrics';
import {
  MetricsServer,
  ObservabilityModule,
  resolveMetricsListen,
  DEFAULT_METRICS_HOST,
} from './observability.module';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';

@Controller()
class ProbeController {
  @Get('orders/:id')
  getOrder(@Param('id') id: string) {
    return { id };
  }

  @Post('contacts')
  create(@Body() body: unknown) {
    return { ok: Boolean(body) };
  }

  @Get('health/live')
  live() {
    return { status: 'ok' };
  }

  @Get('boom')
  boom() {
    throw new Error('kaboom');
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationMiddleware).forRoutes('*');
  }
}

const lines: string[] = [];

describe('access log (Risk 7)', () => {
  let app: INestApplication;
  const metrics = createApiMetrics();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use(createAccessLogMiddleware(metrics, (line) => lines.push(line)));
    await app.init();
  });
  afterAll(async () => app.close());

  it('logs method, route template, status, duration and correlation id only', async () => {
    lines.length = 0;
    await request(app.getHttpServer())
      .get('/orders/5f1c9a5e-0000-4000-8000-000000000001?phone=0901234567&email=a@b.vn')
      .set('x-correlation-id', 'corr-risk7-0001')
      .expect(200);
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]);
    expect(entry.message).toBe('http_request');
    expect(entry.correlationId).toBe('corr-risk7-0001');
    expect(entry.metadata.method).toBe('GET');
    expect(entry.metadata.route).toBe('/orders/:id');
    expect(entry.metadata.status).toBe(200);
    expect(typeof entry.metadata.duration_ms).toBe('number');
    expect(Object.keys(entry.metadata).sort()).toEqual(['duration_ms', 'method', 'route', 'status']);
    for (const leaked of ['5f1c9a5e', '0901234567', 'a@b.vn', 'phone', '127.0.0.1', '::']) {
      expect(lines[0]).not.toContain(leaked);
    }
  });

  it('never logs request bodies', async () => {
    lines.length = 0;
    await request(app.getHttpServer())
      .post('/contacts')
      .send({ full_name: 'Nguyen Van A', address: '12 Ly Thuong Kiet' })
      .expect(201);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('Nguyen');
    expect(lines[0]).not.toContain('Ly Thuong Kiet');
    expect(JSON.parse(lines[0]).metadata.route).toBe('/contacts');
  });

  it('labels unmatched paths as unmatched and logs server errors at error level', async () => {
    lines.length = 0;
    await request(app.getHttpServer()).get('/no/such/0901234567').expect(404);
    await request(app.getHttpServer()).get('/boom').expect(500);
    const [miss, boom] = lines.map((line) => JSON.parse(line));
    expect(miss.metadata.route).toBe('unmatched');
    expect(miss.level).toBe('warn');
    expect(lines[0]).not.toContain('0901234567');
    expect(boom.metadata.status).toBe(500);
    expect(boom.level).toBe('error');
  });

  it('counts successful health probes in metrics without logging them', async () => {
    lines.length = 0;
    await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(lines).toHaveLength(0);
    expect(metrics.httpRequests.get({ method: 'GET', route: '/health/live', status: '200' })).toBe(
      1
    );
    expect(shouldLog('/health/ready', 503)).toBe(true);
    const text = await metrics.registry.render();
    expect(text).toContain(
      'shipde_http_requests_total{method="GET",route="/orders/:id",status="200"} 1'
    );
    expect(text).toContain(
      'shipde_http_request_duration_seconds_count{method="GET",route="/orders/:id"} 1'
    );
  });

  it('formats through the shared redacting formatter', () => {
    const entry = JSON.parse(
      formatAccessLog({ method: 'GET', route: '/x', status: 200, duration_ms: 1.5 })
    );
    expect(entry.service).toBe('api');
    expect(entry.level).toBe('info');
  });
});

describe('private metrics listener (Risk 7)', () => {
  it('resolves the listener: production on by default, loopback, explicit opt-in elsewhere', () => {
    expect(resolveMetricsListen({ NODE_ENV: 'production' })).toEqual({
      enabled: true,
      host: DEFAULT_METRICS_HOST,
      port: 9464,
    });
    expect(resolveMetricsListen({ NODE_ENV: 'test' }).enabled).toBe(false);
    expect(resolveMetricsListen({ NODE_ENV: 'production', METRICS_PORT: 'off' }).enabled).toBe(
      false
    );
    expect(resolveMetricsListen({ METRICS_PORT: '9500' })).toEqual({
      enabled: true,
      host: '127.0.0.1',
      port: 9500,
    });
    expect(() => resolveMetricsListen({ METRICS_PORT: '95x' })).toThrow();
  });

  it('serves /metrics on its own port and not on the public API port', async () => {
    const previous = { port: process.env.METRICS_PORT, host: process.env.METRICS_HOST };
    // Port 1 is invalid for the listener check below; use an ephemeral free port instead.
    const net = await import('node:net');
    const freePort = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
      });
    });
    process.env.METRICS_PORT = String(freePort);
    process.env.METRICS_HOST = '127.0.0.1';
    const moduleRef = await Test.createTestingModule({
      imports: [ProbeModule, ObservabilityModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        $queryRaw: async () => [],
        onModuleInit: async () => undefined,
        onModuleDestroy: async () => undefined,
      })
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    try {
      await app.init();
      const server = app.get(MetricsServer);
      expect(server.address).toEqual({ host: '127.0.0.1', port: freePort });

      await request(app.getHttpServer()).get('/orders/abc').expect(200);
      await request(app.getHttpServer()).get('/metrics').expect(404);

      const scrape = await fetch(`http://127.0.0.1:${freePort}/metrics`);
      expect(scrape.status).toBe(200);
      expect(scrape.headers.get('content-type')).toContain('text/plain; version=0.0.4');
      const body = await scrape.text();
      expect(body).toContain(
        'shipde_http_requests_total{method="GET",route="/orders/:id",status="200"} 1'
      );
      expect(body).toContain('# TYPE shipde_outbox_backlog gauge');
      expect(body).toContain('# TYPE shipde_tracking_poll_lag_seconds gauge');

      const other = await fetch(`http://127.0.0.1:${freePort}/orders/abc`);
      expect(other.status).toBe(404);
    } finally {
      await app.close();
      if (previous.port === undefined) delete process.env.METRICS_PORT;
      else process.env.METRICS_PORT = previous.port;
      if (previous.host === undefined) delete process.env.METRICS_HOST;
      else process.env.METRICS_HOST = previous.host;
    }
    // Closed with the app: the port is free again.
    await expect(fetch(`http://127.0.0.1:${freePort}/metrics`)).rejects.toThrow();
  });
});
