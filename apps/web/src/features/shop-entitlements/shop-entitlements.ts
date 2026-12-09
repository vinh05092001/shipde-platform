import { createContext, useContext } from 'react';
import type { ShopCapabilityId, ShopLimitStatus, ShopLimitValues } from '@shipde/contracts';

/**
 * FEAT-ADM-06: the shop's effective capabilities and reached limits, read once from `/me` by the
 * shell. Hiding an entry point is a convenience only; every module enforces CAPABILITY_DISABLED
 * and SHOP_LIMIT_REACHED on the server. Unknown (`null`) shows everything.
 */
export type Capability = ShopCapabilityId;
export type LimitKey = keyof ShopLimitValues;

export interface ShopEntitlements {
  capabilities: Partial<Record<Capability, boolean>> | null;
  limits: Partial<Record<LimitKey, ShopLimitStatus>> | null;
}

export const UNKNOWN_ENTITLEMENTS: ShopEntitlements = { capabilities: null, limits: null };

export const LIMIT_KEYS: readonly LimitKey[] = [
  'max_active_users',
  'max_warehouses',
  'max_branches',
  'max_carrier_accounts',
];

export const LIMIT_NOUN: Record<LimitKey, string> = {
  max_active_users: 'người dùng',
  max_warehouses: 'kho',
  max_branches: 'chi nhánh',
  max_carrier_accounts: 'tài khoản hãng',
};

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** Keeps only well-formed entries of a `/me` profile; anything else reads as unknown. */
export function entitlementsOf(profile: unknown): ShopEntitlements {
  if (!profile || typeof profile !== 'object') return UNKNOWN_ENTITLEMENTS;
  const { capabilities, shop_limits } = profile as Record<string, unknown>;
  let caps: ShopEntitlements['capabilities'] = null;
  if (capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)) {
    caps = {};
    for (const [key, value] of Object.entries(capabilities))
      if (typeof value === 'boolean') caps[key as Capability] = value;
  }
  let limits: ShopEntitlements['limits'] = null;
  if (shop_limits && typeof shop_limits === 'object' && !Array.isArray(shop_limits)) {
    limits = {};
    for (const key of LIMIT_KEYS) {
      const s = (shop_limits as Record<string, unknown>)[key] as Record<string, unknown> | null;
      if (s && isCount(s.limit) && isCount(s.used) && typeof s.reached === 'boolean')
        limits[key] = { limit: s.limit, used: s.used, reached: s.reached };
    }
  }
  return { capabilities: caps, limits };
}

/** Only an explicit `false` hides an entry point. */
export function capabilityOn(e: ShopEntitlements, capability: Capability): boolean {
  return e.capabilities?.[capability] !== false;
}

export function limitMessage(e: ShopEntitlements, key: LimitKey): string | null {
  const status = e.limits?.[key];
  if (!status?.reached) return null;
  return `Đã đạt hạn mức ${status.limit} ${LIMIT_NOUN[key]}. Liên hệ quản trị nền tảng để nâng hạn mức.`;
}

export const ShopEntitlementsContext = createContext<ShopEntitlements>(UNKNOWN_ENTITLEMENTS);

export function useCapability(capability: Capability): boolean {
  return capabilityOn(useContext(ShopEntitlementsContext), capability);
}

/** The visible message for a create button whose limit is reached, otherwise null. */
export function useLimitMessage(key: LimitKey): string | null {
  return limitMessage(useContext(ShopEntitlementsContext), key);
}
