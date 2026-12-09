/**
 * A minimal Prometheus text-format (0.0.4) registry: counters, fixed-bucket histograms and
 * gauges whose value is read at scrape time. Hand-rolled on purpose so the API gains no new
 * dependency (Risk 7, review-0912-architecture.md). Label values are escaped per the format.
 */

type Labels = Record<string, string>;

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function renderLabels(labels: Labels, extra?: [string, string]): string {
  const pairs = Object.keys(labels)
    .sort()
    .map((name) => `${name}="${escapeLabelValue(labels[name])}"`);
  if (extra) pairs.push(`${extra[0]}="${escapeLabelValue(extra[1])}"`);
  return pairs.length ? `{${pairs.join(',')}}` : '';
}

function labelKey(labels: Labels): string {
  return JSON.stringify(
    Object.keys(labels)
      .sort()
      .map((name) => [name, labels[name]])
  );
}

function formatNumber(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return '+Inf';
  if (value === -Infinity) return '-Inf';
  return String(value);
}

interface Metric {
  readonly name: string;
  render(): Promise<string[]> | string[];
}

export class Counter implements Metric {
  private readonly values = new Map<string, { labels: Labels; value: number }>();

  constructor(
    readonly name: string,
    private readonly help: string
  ) {}

  inc(labels: Labels = {}, by = 1): void {
    const key = labelKey(labels);
    const entry = this.values.get(key);
    if (entry) entry.value += by;
    else this.values.set(key, { labels: { ...labels }, value: by });
  }

  get(labels: Labels = {}): number {
    return this.values.get(labelKey(labels))?.value ?? 0;
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const { labels, value } of this.values.values()) {
      lines.push(`${this.name}${renderLabels(labels)} ${formatNumber(value)}`);
    }
    return lines;
  }
}

export const DEFAULT_LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export class Histogram implements Metric {
  private readonly series = new Map<
    string,
    { labels: Labels; counts: number[]; sum: number; count: number }
  >();

  constructor(
    readonly name: string,
    private readonly help: string,
    private readonly buckets: readonly number[] = DEFAULT_LATENCY_BUCKETS
  ) {}

  observe(labels: Labels, value: number): void {
    const key = labelKey(labels);
    let entry = this.series.get(key);
    if (!entry) {
      entry = { labels: { ...labels }, counts: this.buckets.map(() => 0), sum: 0, count: 0 };
      this.series.set(key, entry);
    }
    this.buckets.forEach((bound, index) => {
      if (value <= bound) entry.counts[index] += 1;
    });
    entry.sum += value;
    entry.count += 1;
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const { labels, counts, sum, count } of this.series.values()) {
      this.buckets.forEach((bound, index) => {
        lines.push(
          `${this.name}_bucket${renderLabels(labels, ['le', formatNumber(bound)])} ${counts[index]}`
        );
      });
      lines.push(`${this.name}_bucket${renderLabels(labels, ['le', '+Inf'])} ${count}`);
      lines.push(`${this.name}_sum${renderLabels(labels)} ${formatNumber(sum)}`);
      lines.push(`${this.name}_count${renderLabels(labels)} ${count}`);
    }
    return lines;
  }
}

export type GaugeSample = { labels?: Labels; value: number };

/**
 * A gauge read at scrape time. A collector that throws or exceeds its timeout emits no samples
 * and is reported through `onError`; it never fails the whole scrape.
 */
export class Gauge implements Metric {
  private collecting?: Promise<GaugeSample[]>;

  constructor(
    readonly name: string,
    private readonly help: string,
    private readonly collect: () => Promise<GaugeSample[]> | GaugeSample[],
    private readonly timeoutMs = 2000,
    private readonly onError?: (gauge: string) => void
  ) {}

  async render(): Promise<string[]> {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A scrape timeout does not cancel PostgreSQL. Share unfinished work across scrapes.
      this.collecting ??= Promise.resolve()
        .then(() => this.collect())
        .finally(() => {
          this.collecting = undefined;
        });
      const samples = await Promise.race([
        this.collecting,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('collector timeout')), this.timeoutMs);
        }),
      ]);
      for (const sample of samples) {
        lines.push(
          `${this.name}${renderLabels(sample.labels ?? {})} ${formatNumber(sample.value)}`
        );
      }
    } catch {
      this.onError?.(this.name);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return lines;
  }
}

export class MetricsRegistry {
  private readonly metrics: Metric[] = [];

  register<T extends Metric>(metric: T): T {
    if (this.metrics.some((existing) => existing.name === metric.name)) {
      throw new Error(`metric ${metric.name} is already registered`);
    }
    this.metrics.push(metric);
    return metric;
  }

  async render(): Promise<string> {
    const blocks: string[] = [];
    // Gauges first so a collector error is counted in the same scrape.
    const rendered = new Map<Metric, string[]>();
    for (const metric of this.metrics) {
      if (metric instanceof Gauge) rendered.set(metric, await metric.render());
    }
    for (const metric of this.metrics) {
      blocks.push(...(rendered.get(metric) ?? (await metric.render())));
    }
    return `${blocks.join('\n')}\n`;
  }
}

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
