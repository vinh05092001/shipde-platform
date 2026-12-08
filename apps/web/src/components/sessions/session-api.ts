import type { SessionListResponse, SessionRevokeResponse } from '@shipde/contracts';

export function requestSessions(baseUrl: string, token: string, signal?: AbortSignal) {
  return fetch(`${baseUrl}/api/v1/sessions`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
}

export function deleteSession(
  baseUrl: string,
  token: string | null | undefined,
  sessionId: string,
  signal?: AbortSignal
) {
  return fetch(`${baseUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal,
  });
}

export async function revokeCurrentSession(
  token: string,
  isSameSession: () => boolean,
  signal: AbortSignal
): Promise<boolean> {
  const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  const response = await requestSessions(baseUrl, token, signal);
  if (!response.ok || !isSameSession()) return false;

  const list: SessionListResponse = await response.json();
  const matches = list.data.filter((session) => session.is_current === true);
  const current = matches[0];
  if (
    matches.length !== 1 ||
    current.status !== 'ACTIVE' ||
    typeof current.session_id !== 'string' ||
    !current.session_id ||
    !isSameSession()
  ) {
    return false;
  }

  const revoke = await deleteSession(baseUrl, token, current.session_id, signal);
  if (!revoke.ok) return false;
  const result: SessionRevokeResponse = await revoke.json();
  return result.session_id === current.session_id && result.status === 'REVOKED';
}

/**
 * Logout (P1-1): ask the API to revoke the server session first, wait at most `timeoutMs`, then
 * clear local state whatever the outcome, so a dead network never leaves the user signed in.
 */
export async function revokeThenClear(
  token: string | null | undefined,
  clear: () => void,
  revoke: (token: string, signal: AbortSignal) => Promise<unknown>,
  timeoutMs = 3_000
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!token) return;
    const controller = new AbortController();
    await Promise.race([
      revoke(token, controller.signal).catch(() => false),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve(false);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    clear();
  }
}
