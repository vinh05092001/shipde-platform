import { useEffect, useState, useRef } from 'react';

/** A plain left click on a link that would replace this page (not a new tab, download or anchor). */
function leavingLink(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return null;
  if (link.target && link.target !== '_self') return null;
  const url = new URL(link.href, window.location.href);
  const here = window.location;
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  return url.origin === here.origin &&
    url.pathname === here.pathname &&
    url.search === here.search &&
    url.hash
    ? null
    : url.href;
}

/**
 * Shared screen contract: a dirty form warns before it is closed, reloaded or left through a link,
 * including client-side links in the shell (captured before React handles the click).
 */
export function useLeaveGuard(dirty: boolean) {
  const [destination, setDestination] = useState<string | null>(null);
  const leaving = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      if (leaving.current) {
        leaving.current = false;
        return;
      }
      event.preventDefault();
      event.returnValue = '';
    };
    const click = (event: MouseEvent) => {
      const href = leavingLink(event);
      if (!href) return;
      setDestination(href);
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);
  return {
    destination,
    stay: () => setDestination(null),
    go: () => {
      if (!destination) return;
      leaving.current = true;
      window.location.assign(destination);
    },
  };
}
