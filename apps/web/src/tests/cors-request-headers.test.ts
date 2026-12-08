import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// A browser drops a cross-origin request whose preflight names a header the API does not
// allow, so the screen shows "unavailable" for every role (P1 on /reconciliation/settlement-thresholds).
const here = dirname(fileURLToPath(import.meta.url));
const webSrc = join(here, '..');
const corsSource = readFileSync(join(webSrc, '../../api/src/cors.ts'), 'utf8');
const allowMatch = /allowedHeaders:\s*\[([^\]]*)\]/.exec(corsSource);
const ALLOWED = new Set(
  (allowMatch?.[1] ?? '')
    .split(',')
    .map((s) =>
      s
        .trim()
        .replace(/^['"]|['"]$/g, '')
        .toLowerCase()
    )
    .filter(Boolean)
);
// Safelisted request headers never trigger a preflight check.
for (const name of ['accept', 'accept-language', 'content-language']) ALLOWED.add(name);

const customHeader = /['"](X-[A-Za-z-]+)['"]\s*:/gi;

describe('web requests only use headers the API CORS policy allows', () => {
  it('detects lowercase and mixed-case custom headers', () => {
    const source = '{"x-example": 1, "X-ExAmPlE": 2}';
    assert.deepEqual(
      Array.from(source.matchAll(customHeader), (m) => m[1]),
      ['x-example', 'X-ExAmPlE']
    );
  });

  it('reads the API allowlist', () => {
    assert.ok(ALLOWED.has('authorization'));
    assert.ok(ALLOWED.has('x-correlation-id'));
  });

  it('settlement thresholds list sends only allowed headers', async () => {
    const seen: string[] = [];
    const g = globalThis as Record<string, unknown>;
    const saved = { window: g.window, localStorage: g.localStorage, fetch: g.fetch };
    g.window = globalThis;
    g.localStorage = { getItem: () => 'token-for-test' };
    g.fetch = async (_url: string, init: RequestInit) => {
      seen.push(...Object.keys(init.headers as Record<string, string>));
      return new Response(
        JSON.stringify({ data: [], meta: { correlation_id: 'c-1', page: 1, page_size: 50 } }),
        { status: 200 }
      );
    };
    try {
      const { listSettlementThresholds } = await import(
        '../features/settlement-thresholds/settlement-thresholds-api'
      );
      const out = await listSettlementThresholds();
      assert.deepEqual(out.items, []);
    } finally {
      Object.assign(g, saved);
    }
    assert.ok(seen.length > 0);
    for (const name of seen) assert.ok(ALLOWED.has(name.toLowerCase()), `header ${name}`);
  });

  it('no feature client names a custom header outside the allowlist', () => {
    const featuresDir = join(webSrc, 'features');
    const offenders: string[] = [];
    for (const file of readdirSync(featuresDir, { recursive: true })) {
      const path = String(file);
      if (!/\.tsx?$/.test(path)) continue;
      const text = readFileSync(join(featuresDir, path), 'utf8');
      for (const m of text.matchAll(customHeader)) {
        if (!ALLOWED.has(m[1].toLowerCase())) offenders.push(`${path}: ${m[1]}`);
      }
    }
    assert.deepEqual(offenders, []);
  });
});
