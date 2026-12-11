import { AsyncLocalStorage } from 'node:async_hooks';

export const TENANT_SETTING = 'app.tenant_id';

const tenantStorage = new AsyncLocalStorage<string | undefined>();

export function getTenantId(): string | undefined {
  return tenantStorage.getStore();
}

export function runWithTenant<T>(tenantId: string | undefined, fn: () => T): T {
  return tenantStorage.run(tenantId, fn);
}

export const MONEY_TENANT_SETTING = 'app.current_merchant_id';

const moneyOperatorStorage = new AsyncLocalStorage<true>();

/** Only explicit trusted application call sites may choose the operator pool. */
export function runAsMoneyOperator<T>(callback: () => T): T {
  return moneyOperatorStorage.run(true, callback);
}

export function isMoneyOperator(): boolean {
  return moneyOperatorStorage.getStore() === true;
}

export type MoneyRlsMode = 'off' | 'audit' | 'enforce';

export function moneyRlsMode(env: NodeJS.ProcessEnv = process.env): MoneyRlsMode {
  const mode = env.DB_RLS_MODE ?? 'off';
  if (mode === 'off' || mode === 'audit' || mode === 'enforce') return mode;
  throw new Error('DB_RLS_MODE phải là off, audit hoặc enforce.');
}
