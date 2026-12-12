import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { station } from './quote-station-fixtures';

test('load only the chosen station map, replace it on selection and hide it on request', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {StationList} from './src/features/quote-comparison/StationPanel';
      import {decodeStations} from './src/features/quote-comparison/stations';
      const station = ${JSON.stringify(station)};
      const data = decodeStations({source:'GHN station/get', fetched_at:'2026-12-11T01:00:00Z',
        stations:[station, {...station, id:2, lng:107}, {...station, id:3, lng:null}]});
      createRoot(document.body).render(<StationList loadMapsEmbedKey={async () => 'fixture'} data={data} origin={null}/>);
    `,
    },
    bundle: true,
    write: false,
    define: { 'process.env': '{}', 'process.env.NODE_ENV': '"test"' },
  });
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.route('**/*', (route) => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<title>Bản đồ</title>' });
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const show = page.getByRole('button', { name: 'Xem bản đồ' });
  await expect(show).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Chỉ đường' })).toHaveCount(2);
  await expect(page.getByText(/đường chim bay/)).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(requests).toEqual([]);
  const expected = [106, 107].map(
    (lng) =>
      'https://www.google.com/maps/embed/v1/place?key=fixture&q=10,' +
      lng +
      '&region=VN&language=vi&zoom=16'
  );
  for (const url of expected) {
    await show.first().click();
    const frame = page.locator('iframe');
    await expect(frame).toHaveCount(1);
    await expect(frame).toHaveAttribute('src', url);
    await expect(frame).toHaveAttribute('loading', 'lazy');
    await expect.poll(() => requests.includes(url)).toBe(true);
  }
  await page.getByRole('button', { name: 'Ẩn bản đồ' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(requests).toEqual(expected);
  expect(errors).toEqual([]);
});
