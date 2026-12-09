import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Counter, Gauge, Histogram, MetricsRegistry } from './metrics-registry';
import { createApiMetrics, type MetricsDb } from './api-metrics';

describe('Prometheus text registry (Risk 7)', () => {
  it('renders counters with sorted, escaped labels', async () => {
    const registry = new MetricsRegistry();
    const counter = registry.register(new Counter('t_total', 'Help text.'));
    counter.inc({ route: '/a', method: 'GET' });
    counter.inc({ method: 'GET', route: '/a' }, 2);
    counter.inc({ method: 'POST', route: 'x"y\\z\n' });
    const text = await registry.render();
    assert.ok(text.includes('# HELP t_total Help text.\n# TYPE t_total counter\n'));
    assert.ok(text.includes('t_total{method="GET",route="/a"} 3\n'));
    assert.ok(text.includes('t_total{method="POST",route="x\\"y\\\\z\\n"} 1\n'));
    assert.ok(text.endsWith('\n'));
  });

  it('renders cumulative histogram buckets, +Inf, sum and count', async () => {
    const registry = new MetricsRegistry();
    const histogram = registry.register(new Histogram('lat_seconds', 'Latency.', [0.1, 1]));
    histogram.observe({ route: '/r' }, 0.05);
    histogram.observe({ route: '/r' }, 0.5);
    histogram.observe({ route: '/r' }, 3);
    const text = await registry.render();
    assert.ok(text.includes('# TYPE lat_seconds histogram'));
    assert.ok(text.includes('lat_seconds_bucket{route="/r",le="0.1"} 1'));
    assert.ok(text.includes('lat_seconds_bucket{route="/r",le="1"} 2'));
    assert.ok(text.includes('lat_seconds_bucket{route="/r",le="+Inf"} 3'));
    assert.ok(text.includes('lat_seconds_sum{route="/r"} 3.55'));
    assert.ok(text.includes('lat_seconds_count{route="/r"} 3'));
  });

  it('a failing or slow gauge collector does not fail the scrape and is counted', async () => {
    const registry = new MetricsRegistry();
    const errors = registry.register(new Counter('errors_total', 'Errors.'));
    const onError = (gauge: string) => errors.inc({ gauge });
    registry.register(new Gauge('ok_gauge', 'Ok.', () => [{ value: 7 }], 50, onError));
    registry.register(
      new Gauge('bad_gauge', 'Bad.', () => Promise.reject(new Error('db down')), 50, onError)
    );
    let slowCalls = 0;
    registry.register(
      new Gauge(
        'slow_gauge',
        'Slow.',
        () => {
          slowCalls++;
          return new Promise(() => undefined);
        },
        20,
        onError
      )
    );
    const text = await registry.render();
    assert.ok(text.includes('ok_gauge 7\n'));
    assert.ok(text.includes('# TYPE bad_gauge gauge'));
    assert.doesNotMatch(text, /^bad_gauge /m);
    assert.ok(text.includes('errors_total{gauge="bad_gauge"} 1'));
    assert.ok(text.includes('errors_total{gauge="slow_gauge"} 1'));
    await registry.render();
    assert.equal(slowCalls, 1);
  });

  it('refuses duplicate metric names', () => {
    const registry = new MetricsRegistry();
    registry.register(new Counter('dup_total', 'x'));
    assert.throws(() => registry.register(new Counter('dup_total', 'y')));
  });
});

describe('API metric set', () => {
  it('reports outbox backlog per status, due queue depth and tracking-poll lag', async () => {
    const queries: string[] = [];
    const db: MetricsDb = {
      async $queryRaw<T>(query: TemplateStringsArray): Promise<T> {
        const sql = query.join('?');
        queries.push(sql);
        if (sql.includes('GROUP BY status')) {
          return [
            { status: 'PENDING', count: 4n },
            { status: 'FAILED', count: 2n },
          ] as T;
        }
        if (sql.includes('outbox_events')) return [{ count: 3n }] as T;
        if (sql.includes('tracking_poll_states')) return [{ lag: 42.5 }] as T;
        throw new Error('unexpected query');
      },
    };
    const text = await createApiMetrics(db).registry.render();
    assert.ok(text.includes('shipde_outbox_backlog{status="PENDING"} 4'));
    assert.ok(text.includes('shipde_outbox_backlog{status="PROCESSING"} 0'));
    assert.ok(text.includes('shipde_outbox_backlog{status="FAILED"} 2'));
    assert.ok(text.includes('shipde_queue_depth{queue="outbox"} 3'));
    assert.ok(text.includes('shipde_tracking_poll_lag_seconds 42.5'));
    assert.ok(!text.includes('shipde_metrics_collector_errors_total{'));
    // Every collector query is bounded: grouped counts or a single LIMIT 1 row.
    assert.ok(queries.find((q) => q.includes('tracking_poll_states'))?.includes('LIMIT 1'));
  });

  it('reports zero lag when nothing is overdue and survives a database outage', async () => {
    const empty: MetricsDb = {
      async $queryRaw<T>(query: TemplateStringsArray): Promise<T> {
        return (query.join('').includes('tracking_poll_states') ? [] : [{ count: 0 }]) as T;
      },
    };
    assert.ok(
      (await createApiMetrics(empty).registry.render()).includes(
        'shipde_tracking_poll_lag_seconds 0'
      )
    );

    const down: MetricsDb = {
      $queryRaw: () => Promise.reject(new Error('connection refused')),
    };
    const metrics = createApiMetrics(down, 50);
    metrics.httpRequests.inc({ method: 'GET', route: '/x', status_class: '2xx' });
    const text = await metrics.registry.render();
    assert.ok(
      text.includes('shipde_http_requests_total{method="GET",route="/x",status_class="2xx"} 1')
    );
    assert.ok(
      text.includes('shipde_metrics_collector_errors_total{gauge="shipde_outbox_backlog"} 1')
    );
    assert.ok(
      text.includes(
        'shipde_metrics_collector_errors_total{gauge="shipde_tracking_poll_lag_seconds"} 1'
      )
    );
    assert.ok(!text.includes('connection refused'));
  });
});
