import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import type { SearchResponse } from '@shipde/contracts';
import { SAMPLE_ITEMS } from '../src/tests/search-results-fixture';

// FEAT-COM-01: the standalone /search keyword and type survive reload, Back and Forward through
// the page URL; the header modal never writes the address. Renders the real GlobalSearchContent
// the way app/search/page.tsx does (initial values read from ?q and ?type).
const ORIGIN = 'http://search-url.test';
let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { GlobalSearchContent, readSearchUrl } from './src/components/GlobalSearchModal';
        const standalone = window.__SEARCH_MODE !== 'modal';
        window.history.replaceState(null, '', '/search' + window.location.search);
        const opening = readSearchUrl(window.location.search);
        createRoot(document.getElementById('root')).render(
          standalone
            ? <GlobalSearchContent standalone initialQuery={opening.query} initialType={opening.type} apiBase="${ORIGIN}" />
            : <GlobalSearchContent standalone={false} apiBase="${ORIGIN}" />);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: { 'process.env': '{}', 'process.env.NODE_ENV': '"test"' },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

async function open(page: Page, search: string, mode: 'page' | 'modal' = 'page') {
  const seen: string[] = [];
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Tìm kiếm</title></head><body><div id="root"></div></body></html>',
      })
  );
  await page.route(`${ORIGIN}/api/v1/search**`, (route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    const body: SearchResponse = {
      success: true,
      data: { query: url.searchParams.get('q') ?? '', total: 1, items: SAMPLE_ITEMS.slice(0, 1) },
      meta: { correlation_id: 'corr-search-url' },
    };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(`${ORIGIN}/${search}`);
  await page.evaluate((m) => {
    localStorage.setItem('shipde_token', 'e30.e30.x');
    (window as unknown as { __SEARCH_MODE: string }).__SEARCH_MODE = m;
  }, mode);
  await page.addScriptTag({ content: script });
  return { seen, problems };
}

test('search keyword and type survive reload, Back and Forward, and clear', async ({ page }) => {
  const { seen, problems } = await open(page, '?tab=x');
  const input = page.getByTestId('search-input');
  await expect(page.getByTestId('search-clear-filters')).toHaveCount(0);

  await input.fill('GHN');
  await expect(page).toHaveURL(/\/search\?tab=x&q=GHN$/);
  await page.getByTestId('type-filter-ORDER').click();
  await expect(page).toHaveURL(/\/search\?tab=x&q=GHN&type=ORDER$/);

  await page.goBack();
  await expect(page).toHaveURL(/\/search\?tab=x&q=GHN$/);
  await expect(page.getByTestId('type-filter-ALL')).toHaveAttribute('aria-pressed', 'true');
  await expect(input).toHaveValue('GHN');

  await page.goBack();
  await expect(input).toHaveValue('');

  await page.goForward();
  await page.goForward();
  await expect(input).toHaveValue('GHN');
  await expect(page.getByTestId('type-filter-ORDER')).toHaveAttribute('aria-pressed', 'true');

  await page.reload();
  await page.evaluate(() => localStorage.setItem('shipde_token', 'e30.e30.x'));
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('search-input')).toHaveValue('GHN');
  await expect(page.getByTestId('type-filter-ORDER')).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('search-clear-filters').click();
  await expect(page).toHaveURL(/\/search\?tab=x$/);
  await expect(page.getByTestId('search-input')).toHaveValue('');
  await expect(page.getByTestId('search-clear-filters')).toHaveCount(0);
  expect(seen).toContain('?q=GHN&type=ORDER');
  expect(problems).toEqual([]);
});

test('an unknown type in the URL falls back to all categories', async ({ page }) => {
  const { seen } = await open(page, '?q=GHN&type=zzz');
  await expect(page.getByTestId('search-input')).toHaveValue('GHN');
  await expect(page.getByTestId('type-filter-ALL')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => seen).toEqual(['?q=GHN']);
});

test('the header search modal never writes the page address', async ({ page }) => {
  const { seen } = await open(page, '?tab=x', 'modal');
  await page.getByTestId('search-input').fill('GHN');
  await expect.poll(() => seen).toEqual(['?q=GHN']);
  await page.getByTestId('type-filter-ORDER').click();
  await expect.poll(() => seen.length).toBe(2);
  await expect(page).toHaveURL(/\/search\?tab=x$/);
});
