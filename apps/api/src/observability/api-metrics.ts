import { Counter, Gauge, Histogram, MetricsRegistry, type GaugeSample } from './metrics-registry';

/** The narrow database surface the scrape-time collectors use (PrismaService satisfies it). */
export interface MetricsDb {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

export interface ApiMetrics {
  webhooksInFlight: number;
  registry: MetricsRegistry;
  httpRequests: Counter;
  httpDuration: Histogram;
  collectorErrors: Counter;
  throttleFallback: Counter;
}

/** Outbox statuses reported as backlog: work not yet delivered or parked for an operator. */
export const OUTBOX_BACKLOG_STATUSES = ['PENDING', 'PROCESSING', 'FAILED'] as const;

/**
 * Builds the API metric set (Risk 7). HTTP RED metrics are recorded by the access-log middleware;
 * the gauges read PostgreSQL at scrape time with small indexed queries:
 * - outbox backlog per status (`outbox_events (status, scheduled_at)` index);
 * - queue depth: outbox rows due for dispatch now. The API process has no BullMQ client, so the
 *   due PENDING outbox count is the queue backlog the worker still has to publish;
 * - tracking-poll lag: age of the oldest due `tracking_poll_states` row (`next_poll_at` index).
 */
export function createApiMetrics(db?: MetricsDb, collectorTimeoutMs = 2000): ApiMetrics {
  const registry = new MetricsRegistry();
  const httpRequests = registry.register(
    new Counter(
      'shipde_http_requests_total',
      'HTTP requests by method, route template and status class.'
    )
  );
  const httpDuration = registry.register(
    new Histogram(
      'shipde_http_request_duration_seconds',
      'HTTP request latency by method, route template and status class.'
    )
  );
  const collectorErrors = registry.register(
    new Counter(
      'shipde_metrics_collector_errors_total',
      'Scrape-time collectors that failed or timed out.'
    )
  );
  const throttleFallback = registry.register(
    new Counter(
      'shipde_throttle_fallback_requests_total',
      'Requests evaluated by the instance-local throttle while Redis is unavailable.'
    )
  );
  const onError = (gauge: string) => collectorErrors.inc({ gauge });

  const gauge = (name: string, help: string, collect: () => Promise<GaugeSample[]>) =>
    registry.register(new Gauge(name, help, collect, collectorTimeoutMs, onError));

  gauge('shipde_outbox_backlog', 'Outbox rows not yet delivered, by status.', async () => {
    if (!db) return [];
    const rows = await db.$queryRaw<Array<{ status: string; count: bigint | number }>>`
      SELECT status::text AS status, count(*) AS count FROM outbox_events
      WHERE status IN ('PENDING', 'PROCESSING', 'FAILED') GROUP BY status`;
    const byStatus = new Map(rows.map((row) => [row.status, Number(row.count)]));
    return OUTBOX_BACKLOG_STATUSES.map((status) => ({
      labels: { status },
      value: byStatus.get(status) ?? 0,
    }));
  });

  gauge(
    'shipde_queue_depth',
    'Outbox rows due for dispatch now (the queue backlog the worker must publish).',
    async () => {
      if (!db) return [];
      const rows = await db.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT count(*) AS count FROM outbox_events
        WHERE status = 'PENDING' AND scheduled_at <= now()`;
      return [{ labels: { queue: 'outbox' }, value: Number(rows[0]?.count ?? 0) }];
    }
  );

  gauge(
    'shipde_tracking_poll_lag_seconds',
    'Age in seconds of the oldest due tracking poll (0 when nothing is overdue).',
    async () => {
      if (!db) return [];
      const rows = await db.$queryRaw<Array<{ lag: number | string | null }>>`
        SELECT EXTRACT(EPOCH FROM (now() - next_poll_at))::float8 AS lag
        FROM tracking_poll_states WHERE next_poll_at <= now()
        ORDER BY next_poll_at LIMIT 1`;
      const lag = rows[0]?.lag;
      return [{ value: lag === null || lag === undefined ? 0 : Math.max(0, Number(lag)) }];
    }
  );

  const metrics = {
    registry,
    httpRequests,
    httpDuration,
    collectorErrors,
    throttleFallback,
    webhooksInFlight: 0,
  };
  registry.register(
    new Gauge(
      'shipde_carrier_webhook_backlog',
      'Carrier webhook deliveries awaiting an HTTP outcome on this API instance.',
      () => [{ value: metrics.webhooksInFlight }]
    )
  );
  return metrics;
}
