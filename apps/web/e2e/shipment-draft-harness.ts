import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { ID, ORIGIN, draft, failure, versions, type Stub } from './shipment-draft-fixtures';

// FEAT-SHP-01 Slice B shared harness: the real DraftSection (esbuild bundle) against stubbed
// getShipmentDraft, updateShipmentDraft and listShipmentDraftVersions answers. Every answer is
// checked against the OpenAPI response schema for its operation and status before it is served.
// A test fails on page errors, console errors, foreign or failed requests and any HTTP error it
// did not declare.
// `TIMEOUT` makes the stub drop the request without an answer (`route.abort('timedout')`).
export const TIMEOUT = 'timeout' as const;
export type Queue = (Stub | Promise<Stub> | typeof TIMEOUT)[];

export interface DraftHarness {
  gets: Queue;
  patches: Queue;
  lists: Queue;
  open: (page: Page, queues: { get?: Queue; patch?: Queue; list?: Queue }) => Promise<void>;
  mount: (page: Page) => Promise<void>;
  allow: (page: Page, ...codes: number[]) => void;
  sent: (page: Page) => unknown[];
  pages: (page: Page) => string[];
}

export function draftHarness(): DraftHarness {
  let script = '';
  const state = new WeakMap<
    Page,
    { problems: string[]; allowed: number[]; patches: unknown[]; pages: string[]; timeouts: number }
  >();
  const h: DraftHarness = {
    gets: [],
    patches: [],
    lists: [],
    mount: async (page) => {
      await page.addScriptTag({ content: script });
    },
    open: async (page, queues) => {
      h.gets = queues.get ?? [draft(3)];
      h.patches = queues.patch ?? [];
      h.lists = queues.list ?? [versions(3), versions(4)];
      await page.goto(`${ORIGIN}/`);
      await h.mount(page);
      await expect(page.getByTestId('draft-version')).toHaveText(/Phiên bản \d/);
    },
    allow: (page, ...codes) => state.get(page)?.allowed.push(...codes),
    sent: (page) => state.get(page)?.patches ?? [],
    pages: (page) => state.get(page)?.pages ?? [],
  };

  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { DraftSection } from './src/features/shipment-drafts/DraftSection';
          createRoot(document.getElementById('root')).render(
            <DraftSection id="${ID}" token="tok-1"
              onExpired={() => sessionStorage.setItem('expired', '1')} />);`,
        resolveDir: resolve(process.cwd()),
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      platform: 'browser',
      define: {
        'process.env': '{}',
        'process.env.NODE_ENV': '"test"',
        'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
      },
      tsconfig: resolve('tsconfig.json'),
    });
    script = bundle.outputFiles[0].text;
  });

  test.beforeEach(async ({ page }) => {
    const s = {
      problems: [] as string[],
      allowed: [] as number[],
      patches: [] as unknown[],
      pages: [] as string[],
      timeouts: 0,
    };
    state.set(page, s);
    page.on('pageerror', (e) => s.problems.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
        s.problems.push(`console: ${m.text()}`);
    });
    page.on('request', (r) => {
      if (new URL(r.url()).origin !== ORIGIN) s.problems.push(`foreign: ${r.url()}`);
    });
    page.on('requestfailed', (r) => {
      if (s.timeouts > 0 && r.failure()?.errorText.includes('TIMED_OUT')) s.timeouts--;
      else s.problems.push(`failed: ${r.url()}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !s.allowed.includes(r.status()))
        s.problems.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
    );
    await page.route(`${ORIGIN}/api/v1/shipment-drafts/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      expect(request.headers().authorization).toBe('Bearer tok-1');
      const serve = async (operation: string, queued: Queue[number] | undefined) => {
        if (queued === TIMEOUT) {
          s.timeouts++;
          return route.abort('timedout');
        }
        const stub = await (queued ?? failure(503, 'SERVICE_UNAVAILABLE'));
        expect(contractErrors(operation, stub.status, stub.json), operation).toEqual([]);
        return route.fulfill(stub);
      };
      if (url.pathname.endsWith('/versions')) {
        s.pages.push(url.search);
        return serve('listShipmentDraftVersions', h.lists.shift() ?? versions(3));
      }
      expect(url.pathname).toBe(`/api/v1/shipment-drafts/${ID}`);
      if (request.method() === 'PATCH') {
        s.patches.push(request.postDataJSON());
        return serve('updateShipmentDraft', h.patches.shift());
      }
      expect(request.method()).toBe('GET');
      return serve('getShipmentDraft', h.gets.shift() ?? draft(3));
    });
  });

  test.afterEach(async ({ page }) => {
    expect(state.get(page)?.problems).toEqual([]);
  });

  return h;
}
