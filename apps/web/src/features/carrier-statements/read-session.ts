import { storedSessionToken } from '@/features/branch-activity/api';

export type Panel = 'list' | 'import';

/**
 * The history section's reads under one sign-in (D37). An answer is kept only while the section
 * is mounted, it is the newest read of its panel, and the stored session is still the token it
 * was sent with; otherwise it resolves to null and nothing from it is shown.
 */
export function createReadSession(
  token: string,
  currentToken: () => string | null = storedSessionToken
) {
  let live = true;
  const latest: Record<Panel, number> = { list: 0, import: 0 };
  return {
    end() {
      live = false;
    },
    /** Starting a read on a panel also makes every older read of that panel stale. */
    async run<T>(panel: Panel, read: (token: string) => Promise<T>): Promise<T | null> {
      const mine = ++latest[panel];
      const result = await read(token);
      return live && mine === latest[panel] && currentToken() === token ? result : null;
    },
    /** Makes in-flight reads of a panel stale without starting a new one (panel closed). */
    drop(panel: Panel) {
      latest[panel] += 1;
    },
  };
}
