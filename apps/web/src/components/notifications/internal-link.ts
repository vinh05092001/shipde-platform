const BASE = 'https://internal.invalid';

/**
 * D2: a notice link is an internal path with no permission in it. The path is checked after URL parsing,
 * because browsers read `/\host` and `/<tab>/host` as another host. Query strings and fragments are
 * refused, so a link cannot carry a token. Returns null when the link must not be shown.
 */
export function internalPath(link: unknown): string | null {
  if (typeof link !== 'string' || !link.startsWith('/')) return null;
  let url: URL;
  try {
    url = new URL(link, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || url.username || url.password) return null;
  if (link.includes('?') || link.includes('#')) return null;
  // Parsing can also turn a path such as `/.//host` into `//host`.
  return url.pathname.startsWith('//') ? null : url.pathname;
}
