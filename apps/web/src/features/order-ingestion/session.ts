/** True when the session token in storage is still the one this screen was opened with. */
export const isCurrentToken = (token: string) => {
  try {
    return window.localStorage.getItem('shipde_token') === token;
  } catch {
    return false;
  }
};
