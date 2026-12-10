import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { buildBundle, dashboardOk, openPage } from './role-dashboard-harness';

const css = readFileSync('src/app/globals.css', 'utf8').replace(/^@import .*;$/gm, '');

test('palette foregrounds and control outlines meet AA on their intended surfaces', async ({
  page,
}) => {
  await page.addStyleTag({ content: css });
  const ratios = await page.evaluate(() => {
    const probe = document.createElement('span');
    document.body.append(probe);
    function luminance(token: string) {
      probe.style.color = `var(--${token})`;
      const [r, g, b] = getComputedStyle(probe)
        .color.match(/\d+/g)!
        .map(Number)
        .map((n) => {
          const c = n / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const pairs: [string, string, number][] = [];
    for (const surface of ['bg-card', 'bg-app', 'bg-subtle', 'bg-hover', 'primary-subtle']) {
      for (const text of ['text-primary', 'text-secondary', 'text-muted', 'primary']) {
        pairs.push([text, surface, 4.5]);
      }
      pairs.push(['control-border', surface, 3], ['border-focus', surface, 3]);
    }
    for (const tone of ['ok', 'warn', 'risk', 'info']) {
      for (const bg of [`status-${tone}-bg`, 'bg-card']) {
        pairs.push([`status-${tone}-text`, bg, 4.5], [`status-${tone}-border`, bg, 3]);
      }
    }
    for (const shade of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]) {
      pairs.push([shade < 700 ? 'text-primary' : 'bg-card', `brand-${shade}`, 4.5]);
    }
    for (let i = 1; i <= 6; i++) pairs.push([`chart-${i}`, 'bg-card', 3]);
    return pairs.map(([fg, bg, minimum]) => {
      const a = luminance(fg),
        b = luminance(bg);
      return {
        pair: `${fg} / ${bg}`,
        value: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        minimum,
      };
    });
  });
  for (const { pair, value, minimum } of ratios)
    expect(value, pair).toBeGreaterThanOrEqual(minimum);
});

test('urgent badges, active navigation and success strokes respect motion preferences', async ({
  page,
}) => {
  await page.setContent(`
    <nav class="shell-sidebar"><a class="shell-nav-link" aria-current="page">Tổng quan</a></nav>
    <span class="badge-risk badge-urgent">Quá hạn</span>
    <span class="badge-warn">Sắp đến hạn</span>
    <svg class="success-check"><path d="m2 6 3 3 6-6"/></svg>`);
  await page.addStyleTag({ content: css });
  const styles = () =>
    page.evaluate(() => {
      const style = (selector: string, pseudo?: string) =>
        getComputedStyle(document.querySelector(selector)!, pseudo);
      return [
        style('.shell-nav-link', '::before').animationName,
        style('.badge-risk', '::before').animationIterationCount,
        style('.badge-risk', '::before').animationName,
        style('.badge-warn', '::before').animationName,
        style('.success-check path').animationName,
      ];
    });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await styles()).toEqual(['nav-indicator', '2', 'urgent-dot', 'none', 'draw-check']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await styles()).toEqual(['none', '1', 'none', 'none', 'none']);
});

test('KPI shimmer runs on initial figures only and linked tiles lift only with motion', async ({
  page,
}) => {
  const harness = { answers: [dashboardOk()], requests: 0, problems: [] };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openPage(page, await buildBundle(), harness);
  await page.addStyleTag({ content: css });
  const link = page.getByTestId('role-dashboard-tile-exceptions-overdue');
  const shimmer = () => link.evaluate((el) => getComputedStyle(el, '::after').animationName);
  await expect(link).toBeVisible();
  expect(await shimmer()).toBe('kpi-shimmer');
  await link.hover();
  await expect(link).not.toHaveCSS('transform', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await shimmer()).toBe('none');
  await expect(link).toHaveCSS('transform', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByTestId('role-dashboard-reload').click();
  await expect.poll(() => harness.requests).toBe(2);
  expect(await shimmer()).toBe('none');
  expect(harness.problems).toEqual([]);
});
