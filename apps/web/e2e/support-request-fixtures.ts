import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Page, Route } from '@playwright/test';

// FEAT-SUP-01 Slice B1 fixtures for support-request.interactions.spec.ts.
export const ORIGIN = 'http://support.test';
export const CREATE = '/api/v1/support/requests';
export const DRAFT = '/api/v1/drafts/support_request';
// Seeded and PostgreSQL ids are any canonical 8-4-4-4-12 hex UUID.
export const TICKET = 'c0000000-0000-0000-0000-00000000000a';
export const OTHER = 'c0000000-0000-0000-0000-00000000000b';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const SUBJECT = 'Không in được nhãn GHN';
export const DESCRIPTION = 'Bấm in nhãn cho đơn GHN thì trang báo lỗi và không tải được tệp PDF.';

export const ticket = (over: Record<string, unknown> = {}) => ({
  data: {
    id: TICKET,
    merchant_id: '00000000-0000-4000-8000-0000000000aa',
    creator_id: '00000000-0000-4000-8000-000000000001',
    subject: SUBJECT,
    status: 'OPEN',
    version: 1,
    context_type: 'NONE',
    context_id: null,
    created_at: '2026-12-02T03:04:05.000Z',
    updated_at: '2026-12-02T03:04:05.000Z',
    description: DESCRIPTION,
    ...over,
  },
});

export const reply = (
  route: Route,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
export const failure = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});
export const created = (route: Route, id = TICKET) =>
  reply(route, 201, { data: { id } }, { 'x-correlation-id': 'corr-created' });

/** The signed-in shell's /api/v1/me and /api/v1/roles answers, for an owner who may create. */
export const shellProfile = { data: { role: 'SHOP_OWNER' } };
export const shellRoles = {
  data: {
    roles: [
      {
        id: 'r',
        code: 'SHOP_OWNER',
        is_system: true,
        permissions: [{ code: 'support:request_create' }],
      },
    ],
  },
};

// Next's router hooks read the browser address, so the real AppShell runs outside Next.
const navigationStub = `export const usePathname = () => window.location.pathname;
  export const useSearchParams = () => new URLSearchParams(window.location.search);
  export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`;

/**
 * The real support screens inside AuthProvider and the real AppShell, as the root layout mounts
 * them, so a sign-out swaps the shell for bare content exactly as in the app. `endSession` signs
 * out like the account menu.
 */
export async function buildSupportBundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { NewSupportRequest, SupportList, SupportRequestPage } from './src/features/support';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        import { AppShell } from './src/components/shell/AppShell';
        import { getDraftSnapshot } from './src/features/support/draft-store';
        // Read-only view of the draft store, to wait for a leave to settle.
        window.draftText = () => getDraftSnapshot().values.subject;
        function SessionProbe() { window.endSession = useAuth().logout; return null; }
        let root = createRoot(document.getElementById('root'));
        // A fresh AuthProvider reads the stored session again, as after signing in on '/'.
        window.remountApp = () => { root.unmount(); root = createRoot(document.getElementById('root')); };
        const show = (path, page) => {
          window.history.replaceState(null, '', path);
          root.render(<AuthProvider><SessionProbe /><AppShell defaultOpen>{page}</AppShell></AuthProvider>);
        };
        window.renderNew = () => show('/support/new', <NewSupportRequest />);
        window.renderDetail = (id) => show('/support/' + id, <SupportRequestPage id={id} />);
        window.renderList = (search = '') => show('/support' + search, <SupportList />);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    plugins: [
      {
        name: 'next-navigation-stub',
        setup(stub: {
          onResolve: (o: object, f: () => object) => void;
          onLoad: (o: object, f: () => object) => void;
        }) {
          stub.onResolve({ filter: /^next\/navigation$/ }, () => ({
            path: 'nav',
            namespace: 'stub',
          }));
          stub.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: navigationStub }));
        },
      },
    ],
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
    },
    tsconfig: resolve('tsconfig.json'),
  });
  return bundle.outputFiles[0].text;
}

export type Handler = (route: Route) => Promise<void>;

/** FEAT-COM-08 FormDraftResponse for `support_request`. */
export const serverDraft = (version: number, fields: Record<string, string>, savedAt: string) => ({
  data: {
    form_key: 'support_request',
    version,
    fields,
    saved_at: savedAt,
    expires_at: '2026-12-10T03:04:05.000Z',
  },
  meta: { correlation_id: `corr-draft-${version}` },
});

/** No stored draft: a read is 404, a save echoes the next version, a discard is 204. */
export const noDraft: Handler = (route) => {
  const request = route.request();
  if (request.method() === 'GET') return reply(route, 404, failure('RESOURCE_NOT_FOUND'));
  if (request.method() === 'DELETE') return route.fulfill({ status: 204 });
  const body = request.postDataJSON() as { version: number | null; fields: Record<string, string> };
  return reply(
    route,
    200,
    serverDraft((body.version ?? 0) + 1, body.fields, new Date().toISOString())
  );
};
/** Per-test transport: swap `create`/`detail` to answer; `problems` must stay empty. */
export interface SupportHarness {
  create: Handler;
  detail: Handler;
  /** GET, PUT and DELETE /api/v1/drafts/support_request (FEAT-COM-08). */
  draft: Handler;
  /** `body` without `writer`; `writer` is the form instance id each PUT sends (D8). */
  drafts: { method: string; body: unknown; token: string; writer?: unknown }[];
  /** Slice B2: the list, the thread read and the reply send. */
  list: Handler;
  thread: Handler;
  post: Handler;
  /** Slice B3: PATCH /api/v1/support/requests/{id}/status (reopen). */
  statusChange: Handler;
  statusChanges: { body: unknown }[];
  replies: { key: string; body: unknown }[];
  lists: URLSearchParams[];
  sent: { key: string; body: unknown }[];
  reads: string[];
  allowed: number[];
  problems: string[];
}

/** Serves the page and the A1 and shell APIs, signs in an owner and loads the bundle. */
export async function stubSupportPage(page: Page, script: string): Promise<SupportHarness> {
  const h: SupportHarness = {
    create: (route) => created(route),
    detail: (route) => reply(route, 200, ticket()),
    draft: noDraft,
    drafts: [],
    list: (route) => reply(route, 200, { data: [] }),
    thread: (route) =>
      reply(route, 200, { data: [], meta: { correlation_id: 'c', limit: 100, offset: 0 } }),
    post: (route) => reply(route, 500, failure('NONE')),
    statusChange: (route) => reply(route, 500, failure('NONE')),
    statusChanges: [],
    replies: [],
    lists: [],
    sent: [],
    reads: [],
    allowed: [],
    problems: [],
  };
  const seen = h.problems;
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      seen.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    const status = response.status();
    const draftMiss = status === 404 && new URL(response.url()).pathname === DRAFT;
    if (status >= 400 && !draftMiss && !h.allowed.includes(status)) {
      seen.push(`HTTP ${status}: ${new URL(response.url()).pathname}`);
    }
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === CREATE && request.method() === 'POST') {
      h.sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return h.create(route);
    }
    if (path === CREATE && request.method() === 'GET') {
      h.lists.push(new URL(request.url()).searchParams);
      return h.list(route);
    }
    if (path.endsWith('/status') && request.method() === 'PATCH') {
      h.statusChanges.push({ body: request.postDataJSON() });
      return h.statusChange(route);
    }
    if (path.endsWith('/replies') && request.method() === 'POST') {
      h.replies.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return h.post(route);
    }
    if (path.endsWith('/replies') && request.method() === 'GET') return h.thread(route);
    if (path.startsWith(`${CREATE}/`) && request.method() === 'GET') {
      h.reads.push(path.slice(CREATE.length + 1));
      return h.detail(route);
    }
    if (path === DRAFT) {
      const raw = request.method() === 'PUT' ? request.postDataJSON() : null;
      const { writer, ...body } = (raw ?? {}) as Record<string, unknown>;
      const token = (request.headers().authorization ?? '').replace('Bearer ', '');
      h.drafts.push({ method: request.method(), body: raw === null ? null : body, token, writer });
      return h.draft(route);
    }
    if (path === '/api/v1/me') return reply(route, 200, shellProfile);
    if (path === '/api/v1/roles') return reply(route, 200, shellRoles);
    seen.push(`no fixture: ${request.method()} ${path}`);
    return reply(route, 404, failure('NONE'));
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER', full_name: 'A' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  });
  await page.addScriptTag({ content: script });
  return h;
}
