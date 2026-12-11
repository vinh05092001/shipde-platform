export const SESSION_REFERENCE_KEY = 'shipde_session_ref';
export const LEGACY_BEARER_KEY = 'shipde_token';
export const BROWSER_API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const REFERENCE =
  /^cookie-session\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([1-9]\d{0,11})$/i;

function browserTokenClaims(accessToken: string) {
  const payload = accessToken.split('.')[1];
  return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
    sid?: unknown;
    exp?: unknown;
    scope?: unknown;
  };
}

export function purgeUnusableLegacyBearer(storage: Pick<Storage, 'getItem' | 'removeItem'>): void {
  const bearer = storage.getItem(LEGACY_BEARER_KEY);
  if (!bearer) return;
  try {
    const { exp, scope } = browserTokenClaims(bearer);
    if (scope === 'setup' || (typeof exp === 'number' && exp * 1000 <= Date.now())) {
      storage.removeItem(LEGACY_BEARER_KEY);
    }
  } catch {
    // The API still validates the signature and claims of any legacy bearer it receives.
  }
}

export function browserSessionReference(accessToken: string): string | null {
  try {
    const { sid, exp, scope } = browserTokenClaims(accessToken);
    if (scope === 'setup' || typeof sid !== 'string' || !Number.isSafeInteger(exp)) return null;
    const ref = `cookie-session.${sid}.${exp}`;
    return activeBrowserReference(ref) ? ref : null;
  } catch {
    return null;
  }
}

export function activeBrowserReference(reference: string | null): reference is string {
  const parsed = reference && REFERENCE.exec(reference);
  return !!parsed && Number(parsed[2]) * 1000 > Date.now();
}

/**
 * Browser compatibility transport: legacy feature code still passes a session handle in the
 * Authorization slot. On the configured API only, replace a non-credential reference with
 * credentials: include and a stale-tab binding; do not forward it as an authorization header.
 * Explicit bearer consumers (including memory-only MFA setup) still work.
 */
export function sessionFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );
  const auth = headers.get('Authorization');
  const hinted = auth?.startsWith('Bearer cookie-session.');
  const url = URL.parse(
    input instanceof Request ? input.url : input.toString(),
    typeof location === 'undefined' ? undefined : location.href
  );
  const apiOrigin = URL.parse(BROWSER_API)?.origin;
  const permitted =
    url?.origin === apiOrigin &&
    (url?.pathname.startsWith('/api/v1/') || url?.pathname.startsWith('/auth/'));
  if (!hinted) return fetch(input, init);
  const reference = auth?.slice(7) ?? '';
  const match = REFERENCE.exec(reference);
  if (!permitted || !match || !activeBrowserReference(reference))
    return Promise.resolve(new Response(null, { status: 401 }));
  headers.delete('Authorization');
  headers.set('X-ShipDe-Session', match[1]);
  return fetch(input, { ...init, headers, credentials: 'include', redirect: 'error' });
}

/**
 * Slice 1: use a cookie binding if one was installed; otherwise keep an existing
 * bearer-only session working until it expires or signs in again. Never copy the
 * bearer into the reference key. An expired reference is not a reason to downgrade.
 */
export function readBrowserSession(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined'
    ? undefined
    : localStorage
): string | null {
  return storage?.getItem(SESSION_REFERENCE_KEY) ?? storage?.getItem(LEGACY_BEARER_KEY) ?? null;
}

export function isBrowserSessionStorageKey(key: string | null): boolean {
  return key === null || key === SESSION_REFERENCE_KEY || key === LEGACY_BEARER_KEY;
}

export function storeBrowserSession(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  accessToken: string,
  user: unknown,
  merchant: unknown
): string | null {
  const reference = browserSessionReference(accessToken);
  if (!reference) return null;
  storage.setItem('shipde_user', JSON.stringify(user));
  storage.setItem('shipde_merchant', JSON.stringify(merchant));
  storage.setItem(SESSION_REFERENCE_KEY, reference);
  storage.removeItem(LEGACY_BEARER_KEY);
  return reference;
}
