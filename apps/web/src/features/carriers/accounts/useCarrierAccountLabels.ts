'use client';

import { useCarrierAccountOptions, type AccountOptionsState } from './CarrierAccountPicker';

export const useCarrierAccountLabels = (token: string) => useCarrierAccountOptions(token);

/** Do not guess an account name or derive its identity from the order of a page. */
export function carrierAccountLabels(accounts: AccountOptionsState) {
  const known = new Map(accounts.kind === 'ok' ? accounts.options.map((o) => [o.id, o.label]) : []);
  return (accountId: string) => {
    const id = accountId.toLowerCase();
    if (accounts.kind === 'loading') return 'Đang tải tên tài khoản…';
    if (accounts.kind === 'ok') return known.get(id) ?? 'Tài khoản ngoài danh sách';
    return `Tài khoản hãng · …${id.slice(-6)}`;
  };
}
