import { Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { createServer, type Server } from 'node:http';
import { formatStructuredLog } from '@shipde/config';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { createApiMetrics, type ApiMetrics } from './api-metrics';
import { PROMETHEUS_CONTENT_TYPE } from './metrics-registry';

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
export class MetricsServer implements OnApplicationShutdown {
  private server?: Server;
  address?: { host: string; port: number };

  constructor(@Inject(API_METRICS) private readonly metrics: ApiMetrics) {}

  async listen(port: number | undefined): Promise<void> {
    if (port === undefined) return;
    const host = '127.0.0.1';
    const server = createMetricsServer(this.metrics);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve());
      });
    } catch (error: unknown) {
      // Metrics are diagnostics: a taken port must not stop the API from serving traffic.
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Metrics listener failed to start',
          metadata: { port, code: (error as { code?: string })?.code ?? 'unknown' },
        })
      );
      return;
    }
    this.server = server;
    const bound = server.address();
    this.address = {
      host,
      port: typeof bound === 'object' && bound ? bound.port : port,
    };
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.address = undefined;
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
      useFactory: (prisma: PrismaService) => createApiMetrics(prisma),
      inject: [PrismaService],
    },
    MetricsServer,
  ],
  exports: [API_METRICS, MetricsServer],
})
export class ObservabilityModule {}
