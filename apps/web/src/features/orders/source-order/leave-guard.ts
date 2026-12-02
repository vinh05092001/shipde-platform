import { useEffect } from 'react';

export const LEAVE_WARNING = 'Đơn chưa được lưu. Rời trang sẽ mất nội dung đã nhập. Vẫn rời trang?';

/** A plain left click on a link that would replace this page (not a new tab, download or anchor). */
function leavingLink(event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return false;
  if (link.target && link.target !== '_self') return false;
  const url = new URL(link.href, window.location.href);
  const here = window.location;
  return !(url.pathname === here.pathname && url.search === here.search && url.hash);
}

/**
 * Shared screen contract: a dirty form warns before it is closed, reloaded or left through a link,
 * including client-side links in the shell (captured before React handles the click).
 */
export function useLeaveGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const click = (event: MouseEvent) => {
      if (!leavingLink(event)) return;
      // Already confirmed here, so the browser's own unload prompt must not ask a second time.
      if (window.confirm(LEAVE_WARNING)) return window.removeEventListener('beforeunload', unload);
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
}
