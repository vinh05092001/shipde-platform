import { expect, test } from '@playwright/test';

test('production documents use distinct nonces and the sign-in flow hydrates', async ({
  page,
  request,
  baseURL,
}) => {
  if (!baseURL) throw new Error('The production Next server is required');
  const origin = new URL(baseURL).origin;
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) violations.push(message.text());
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  let signIns = 0;
  await page.route('**/auth/login', (route) => {
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'content-type',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    signIns += 1;
    return route.fulfill({
      headers,
      json: {
        data: { status: 'MFA_REQUIRED', challenge_id: 'synthetic-challenge', expires_in: 120 },
      },
    });
  });

  const invite = await page.goto('/invite/accept');
  const policy = invite?.headers()['content-security-policy'];
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("'strict-dynamic'");
  const invitationNonce = policy?.match(/'nonce-([^']+)'/)?.[1];
  expect(invitationNonce).toBeTruthy();
  expect(invite?.headers()['cache-control']).toContain('no-store');
  expect(invite?.headers()['referrer-policy']).toBe('no-referrer');
  await expect(page.getByRole('link', { name: /đăng nhập|quay lại/i }).first()).toBeVisible();
  await page
    .getByRole('link', { name: /đăng nhập|quay lại/i })
    .first()
    .click();
  await expect(page).toHaveURL(new URL('/', baseURL).href);
  await page.locator('input[autocomplete="username"]').fill('owner@example.invalid');
  await page.locator('input[autocomplete="current-password"]').fill('synthetic-demo-only');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
  expect(signIns).toBe(1);

  const tracking = await page.goto('/tracking');
  expect(tracking?.headers()['cache-control']).toContain('no-store');
  const trackingNonce = tracking
    ?.headers()
    ['content-security-policy']?.match(/'nonce-([^']+)'/)?.[1];
  expect(trackingNonce).toBeTruthy();
  expect(trackingNonce).not.toBe(invitationNonce);
  const bootstrapNonces = await page
    .locator('script:not([src])')
    .evaluateAll((scripts) => scripts.map((script) => (script as HTMLScriptElement).nonce));
  expect(bootstrapNonces.length).toBeGreaterThan(0);
  expect([...new Set(bootstrapNonces)]).toEqual([trackingNonce]);
  const asset = await page.locator('script[src^="/_next/static/"]').first().getAttribute('src');
  expect(asset).toBeTruthy();
  const staticAsset = await request.get(asset!);
  expect(staticAsset.ok()).toBeTruthy();
  expect(staticAsset.headers()['cache-control']).toContain('immutable');
  expect(staticAsset.headers()['content-security-policy']).toBeUndefined();
  expect(violations).toEqual([]);
});
