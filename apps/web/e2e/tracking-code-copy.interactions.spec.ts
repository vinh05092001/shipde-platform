import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

// Event audit 08/12 (P2): "Sao chép mã" confirms a real clipboard write through a polite live
// region, and says nothing when the write fails.
const ORIGIN = 'http://tracking-code-copy.test';

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { TrackingCode } from './src/components/ui/OperationalComponents';
        createRoot(document.getElementById('root')).render(<TrackingCode code="GHN88291042" />);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env': '{}', 'process.env.NODE_ENV': '"test"' },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

async function open(page: Page, clipboard: 'ok' | 'fail') {
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((mode) => {
    (window as unknown as { __copied: string[] }).__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          if (mode === 'fail') return Promise.reject(new Error('denied'));
          (window as unknown as { __copied: string[] }).__copied.push(text);
          return Promise.resolve();
        },
      },
    });
  }, clipboard);
  await page.addScriptTag({ content: script });
}

test('copying the code announces "Đã sao chép" politely after the write succeeds', async ({
  page,
}) => {
  await open(page, 'ok');
  const status = page.getByRole('status');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveText('');
  await page.getByRole('button', { name: 'Sao chép mã GHN88291042' }).click();
  await expect(status).toHaveText('Đã sao chép');
  expect(await page.evaluate(() => (window as unknown as { __copied: string[] }).__copied)).toEqual(
    ['GHN88291042']
  );
});

test('a refused clipboard write never claims the code was copied', async ({ page }) => {
  await open(page, 'fail');
  await page.getByRole('button', { name: 'Sao chép mã GHN88291042' }).click();
  await expect(page.getByRole('status')).toHaveText('Chưa sao chép được');
  await expect(page.getByText('Đã sao chép')).toHaveCount(0);
});
