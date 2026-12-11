import { readBrowserSession } from '@/lib/session-transport';
/** True when the session token in storage is still the one this screen was opened with. */
export const isCurrentToken = (token: string) => {
  try {
    return readBrowserSession(window.localStorage) === token;
  } catch {
    return false;
  }
};
