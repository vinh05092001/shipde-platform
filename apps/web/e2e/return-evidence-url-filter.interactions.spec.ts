import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { grant, ORIGIN, reply, signIn } from './return-evidence-fixtures';

// FEAT-COM-06 Slice B2a: the applied list filter on /settings/attachments lives in the address,
// so reload, Back and Forward restore it. Stubbed transport only.
const ATTACHMENTS = '/api/v1/attachments';
let script = '';
let lists: URLSearchParams[] = [];
let problems: string[] = [];

test.beforeAll(() => {
  const webRoot = resolve(process.cwd());
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `return-evidence-url-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReturnEvidenceListPanel } from '../../src/features/return-evidence/ReturnEvidenceListPanel';
import { AuthProvider } from '../../src/context/AuthContext';
createRoot(document.getElementById('root')!).render(<AuthProvider><ReturnEvidenceListPanel /></AuthProvider>);`,
    'utf8'
  );
  try {
    script = execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="test"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
});

test.beforeEach(async ({ page }) => {
  lists = [];
  problems = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/me' || url.pathname === '/api/v1/roles') {
      return grant(['shipment:receive_return'])(route, url.pathname);
    }
    if (url.pathname === ATTACHMENTS) {
      lists.push(url.searchParams);
      return reply(route, 200, {
        success: true,
        data: [],
        meta: { correlation_id: 'corr-list', total: 0, page: 1, page_size: 20 },
      });
    }
    problems.push(`no fixture: ${url.pathname}`);
    return reply(route, 404, {});
  });
  await page.goto(`${ORIGIN}/`);
  await signIn(page);
});

test.afterEach(() => {
  expect(problems).toEqual([]);
});

/** Opens the list at `search`, as reloading or following a link to that address does. */
async function openAt(page: Page, search: string) {
  await page.evaluate((query) => window.history.replaceState(null, '', `/${query}`), search);
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('evidence-list-empty')).toBeVisible();
}

test('an applied filter survives reopening the address and browser Back and Forward', async ({
  page,
}) => {
  const input = page.getByTestId('evidence-filter-input');
  await openAt(page, '?ref=mail&return_ref=GHN123456');
  await expect(input).toHaveValue('GHN123456');
  expect(lists.map((query) => query.get('entity_id'))).toEqual(['GHN123456']);

  await input.fill('GHN777888');
  await page.getByTestId('evidence-filter-submit').click();
  await expect(page).toHaveURL(/\?ref=mail&return_ref=GHN777888$/);
  await expect.poll(() => lists.at(-1)?.get('entity_id')).toBe('GHN777888');

  await page.goBack();
  await expect(input).toHaveValue('GHN123456');
  await expect.poll(() => lists.at(-1)?.get('entity_id')).toBe('GHN123456');
  await page.goForward();
  await expect(input).toHaveValue('GHN777888');
  await expect.poll(() => lists.at(-1)?.get('entity_id')).toBe('GHN777888');

  await page.getByTestId('evidence-filter-clear').click();
  await expect(page).toHaveURL(/\/\?ref=mail$/);
  await expect(input).toHaveValue('');
  await expect.poll(() => lists.at(-1)?.has('entity_id')).toBe(false);
  expect(lists.every((query) => query.get('page') === '1')).toBe(true);
});

test('an invalid filter in the address opens the full list', async ({ page }) => {
  await openAt(page, '?return_ref=GHN%07123');
  await expect(page.getByTestId('evidence-filter-input')).toHaveValue('');
  expect(lists.map((query) => query.has('entity_id'))).toEqual([false]);
});
