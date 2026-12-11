import type { AccountOptionsState } from '@/features/carriers/accounts/CarrierAccountPicker';

export function statementAccountLabel(accounts: AccountOptionsState, accountId: string) {
  return accounts.kind === 'ok'
    ? accounts.options.find((option) => option.id === accountId.toLowerCase())?.label
    : undefined;
}
