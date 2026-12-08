import type { NavTarget } from './shell/navigation';

/**
 * FEAT-COM-01 overview entry (owner UI audit 08/12, P1): a signed-in user who opens
 * the bare root `/` (sign-in landing, logo and breadcrumb home) lands on the scoped
 * role dashboard instead of the fixture-backed Control Tower, when the shell grants it.
 * Explicit `?view=` tabs, including the Control Tower navigation target
 * `/?view=dashboard`, and signed-out access at `/` are unchanged.
 */
export function overviewEntryRedirect(
  view: string | null,
  targets: readonly Pick<NavTarget, 'href'>[]
): '/dashboard' | null {
  if (view !== null && view !== '') return null;
  return targets.some(({ href }) => href === '/dashboard') ? '/dashboard' : null;
}
