/**
 * The reset link carries its token in `?token=` (leak-scrape P2-3). Once the page has read it, drop
 * the query from the address bar so it is not kept in history, bookmarks or screenshots; the
 * matching `/invite/accept` page does the same for its token.
 */
export function stripResetTokenFromAddressBar(win?: {
  history?: { replaceState: (data: null, unused: string, url?: string) => void };
  location?: { pathname: string; search: string };
}) {
  if (!win?.history?.replaceState || !win.location) return;
  if (!new URLSearchParams(win.location.search).has('token')) return;
  win.history.replaceState(null, '', win.location.pathname);
}
