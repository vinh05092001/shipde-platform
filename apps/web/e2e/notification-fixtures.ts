import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type Route, type TestInfo } from '@playwright/test';
import type { NotificationDeliveryRecoveryItemDto, NotificationItemDto } from '@shipde/contracts';

/**
 * FEAT-COM-09 browser fixtures. Every record is synthetic. This fake API only proves how the UI uses the
 * contract; it is not evidence of storage, authorization or delivery. The API and worker DB suites cover those.
 */
export const token = (name: string) =>
  [
    'e30',
    Buffer.from(JSON.stringify({ name, exp: 4_102_444_800 })).toString('base64url'),
    'x',
  ].join('.');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function notice(n: number, over: Partial<NotificationItemDto> = {}): NotificationItemDto {
  return {
    id: uuid(n),
    event_type: 'EVT-COM-09-01',
    event_label: 'Bảo mật/tài khoản',
    severity: 'high',
    title: `Thông báo mẫu ${n}`,
    body: `Nội dung mẫu ${n}`,
    source_type: 'user',
    source_id: `fixture-${n}`,
    group_key: `fixture-group-${n}`,
    digest_count: 1,
    link_path: '/settings/notifications',
    status: 'ACTIVE',
    read_at: null,
    resolved_at: null,
    created_at: '2026-12-01T18:30:00.000Z',
    ...over,
  } as NotificationItemDto;
}

export function delivery(
  n: number,
  over: Partial<NotificationDeliveryRecoveryItemDto> = {}
): NotificationDeliveryRecoveryItemDto {
  return {
    id: uuid(n),
    notification_id: uuid(n + 500),
    event_type: 'EVT-COM-09-01',
    severity: 'high',
    title: `Email mẫu ${n}`,
    recipient_email_masked: 'f***@example.test',
    channel: 'email',
    state: 'UNKNOWN',
    attempts: 1,
    provider_submission_id: `fixture-submission-${n}`,
    provider_message_id: null,
    last_error_code: 'PROVIDER_TIMEOUT',
    created_at: '2026-12-01T18:30:00.000Z',
    updated_at: '2026-12-01T18:30:00.000Z',
    ...over,
  };
}

export async function reply(
  route: Route,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin':
        route.request().headers().origin ?? new URL(route.request().url()).origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization, content-type, x-shipde-session',
      'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'access-control-expose-headers': 'x-correlation-id',
      'x-correlation-id': 'fixture-correlation',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}
export const ok = (route: Route, data: unknown) => reply(route, 200, { data, meta: {} });
export const fail = (route: Route, status: number, message = 'Lỗi mẫu', extra = {}) =>
  reply(route, status, {
    error: { code: 'FIXTURE', message, retryable: false, next_action: null, fields: [], ...extra },
  });

export type Handler = (route: Route, url: URL) => Promise<unknown>;

/** Keys are `METHOD /path`; a later `routes[key] = ...` in a test replaces the answer. */
export async function installApi(page: Page, routes: Record<string, Handler>, role = 'OWNER') {
  const calls: { key: string; token: string; sessionId: string; search: string; body: unknown }[] =
    [];
  const all: Record<string, Handler> = routes;
  all['GET /me'] ??= (route) =>
    ok(route, { role, timezone: 'Asia/Ho_Chi_Minh', email_usable: true });
  all['GET /roles'] ??= (route) =>
    ok(route, {
      roles: [
        { id: 'r', code: role, is_system: true, permissions: [{ code: 'claim:verify_submit' }] },
      ],
    });
  await page.route(/\/api\/v1\//, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return reply(route, 204, {});
    const url = new URL(request.url());
    const key = `${request.method()} ${url.pathname.replace('/api/v1', '')}`;
    calls.push({
      key,
      token: request.headers().authorization?.replace('Bearer ', '') ?? '',
      sessionId: request.headers()['x-shipde-session'] ?? '',
      search: url.search,
      body: request.postDataJSON(),
    });
    const handler = all[key];
    return handler ? handler(route, url) : fail(route, 404, `No fixture for ${key}`);
  });
  return calls;
}

export async function signIn(page: Page, name = 'a', role = 'OWNER') {
  await page.addInitScript(
    ([value, userRole]) => {
      if (localStorage.getItem('shipde_token')) return;
      localStorage.setItem('shipde_token', value);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'u', merchant_id: 'm', full_name: 'Người dùng mẫu', role: userRole })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
    },
    [token(name), role]
  );
}

/**
 * AC-COM-09-12 evidence for one UI state: axe A/AA, no sideways scroll, and a screenshot per viewport.
 * On older pages, `scope` limits axe to the part FEAT-COM-09 changed.
 */
export async function checkState(page: Page, info: TestInfo, name: string, scope = 'main') {
  for (const [label, width, height] of [
    ['desktop', 1280, 800],
    ['mobile', 375, 812],
  ] as const) {
    await page.setViewportSize({ width, height });
    const axe = await new AxeBuilder({ page })
      .include(scope)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations, `${name} (${label})`).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, `${name} (${label}) must not scroll sideways`).toBeLessThanOrEqual(0);
    await info.attach(`${name}-${label}`, {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}
