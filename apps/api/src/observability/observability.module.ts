import {
  Inject,
  Injectable,
  MiddlewareConsumer,
  Module,
  NestModule,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { createServer, type Server } from 'node:http';
import { formatStructuredLog } from '@shipde/config';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { createAccessLogMiddleware } from './access-log.middleware';
import { createApiMetrics, type ApiMetrics } from './api-metrics';
import { PROMETHEUS_CONTENT_TYPE } from './metrics-registry';

export const DEFAULT_METRICS_PORT = 9464;
export const DEFAULT_METRICS_HOST = '127.0.0.1';

export interface MetricsListenConfig {
  enabled: boolean;
  host: string;
  port: number;
}

/**
 * Where the private metrics listener binds. It is a separate port from the public API, bound to
 * loopback by default, and Caddy never proxies it (infra/prod/Caddyfile routes only to
 * API_UPSTREAM/WEB_UPSTREAM). On by default in production; elsewhere only when METRICS_PORT is
 * set, so parallel test apps never compete for one port. METRICS_PORT=0/off disables it.
 */
export function resolveMetricsListen(env: NodeJS.ProcessEnv = process.env): MetricsListenConfig {
  const host = env.METRICS_HOST?.trim() || DEFAULT_METRICS_HOST;
  const raw = env.METRICS_PORT?.trim();
  if (raw === undefined || raw === '') {
    return {
      enabled: env.NODE_ENV === 'production',
      host,
      port: DEFAULT_METRICS_PORT,
    };
  }
  if (raw === '0' || raw.toLowerCase() === 'off') return { enabled: false, host, port: 0 };
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('METRICS_PORT must be a port number 1-65535, 0 or off');
  }
  return { enabled: true, host, port };
}

export const API_METRICS = Symbol('API_METRICS');

/** Serves GET /metrics on the private listener; every other path answers 404. */
export function createMetricsServer(metrics: ApiMetrics): Server {
  return createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || path !== '/metrics') {
      res.statusCode = 404;
      res.end();
      return;
    }
    metrics.registry.render().then(
      (body) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', PROMETHEUS_CONTENT_TYPE);
        res.end(body);
      },
      () => {
        res.statusCode = 500;
        res.end();
      }
    );
  });
}

@Injectable()
export class MetricsServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private server?: Server;
  address?: { host: string; port: number };

  constructor(@Inject(API_METRICS) private readonly metrics: ApiMetrics) {}

  async onApplicationBootstrap(): Promise<void> {
    const listen = resolveMetricsListen();
    if (!listen.enabled) return;
    const server = createMetricsServer(this.metrics);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(listen.port, listen.host, () => resolve());
      });
    } catch (error: unknown) {
      // Metrics are diagnostics: a taken port must not stop the API from serving traffic.
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Metrics listener failed to start',
          metadata: { port: listen.port, code: (error as { code?: string })?.code ?? 'unknown' },
        })
      );
      return;
    }
    this.server = server;
    const bound = server.address();
    this.address = {
      host: listen.host,
      port: typeof bound === 'object' && bound ? bound.port : listen.port,
    };
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/**
 * Risk 7 (review-0912-architecture.md): structured access log for every API request and a
 * Prometheus endpoint on a private port. Error responses themselves are handled by the global
 * exception filter (TASK-FOUND-04, PR #1407), not here.
 */
@Module({
  imports: [PrismaModule],
  providers: [
    {
      provide: API_METRICS,
      useFactory: (prisma?: PrismaService) => createApiMetrics(prisma),
      inject: [{ token: PrismaService, optional: true }],
    },
    MetricsServer,
  ],
  exports: [API_METRICS, MetricsServer],
})
export class ObservabilityModule implements NestModule {
  constructor(@Optional() @Inject(API_METRICS) private readonly metrics?: ApiMetrics) {}

  configure(consumer: MiddlewareConsumer): void {
    if (!this.metrics) return;
    consumer.apply(createAccessLogMiddleware(this.metrics)).forRoutes('*');
  }
}
