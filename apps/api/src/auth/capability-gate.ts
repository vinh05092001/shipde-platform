import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from './auth.service';
import {
  CAPABILITIES,
  effectiveCapabilities,
  type Capability,
  type CapabilityState,
} from './shop-entitlement';

/**
 * FEAT-ADM-06 D4: the one capability check every module calls at its service entry.
 *
 * The catalog is read once per request: pass the request's actor (or request) object as `scope`
 * and later checks in the same request reuse the first read. Without a scope every call reads.
 * A shopless caller (no merchant id) is not a shop and is left to the module's own access rules.
 */

type Reader = Pick<Prisma.TransactionClient, 'productCapability'>;

const perRequest = new WeakMap<object, Map<string, Promise<CapabilityState[]>>>();

const LABELS: Record<Capability, string> = {
  CARRIER_PERFORMANCE_READ: 'Báo cáo hiệu suất hãng',
  COD_BANK_RECONCILIATION: 'Đối soát ngân hàng COD',
  AUTO_ROUTING: 'Tự động chọn hãng',
  BULK_IMPORT: 'Nhập hàng loạt',
  DATA_EXPORT: 'Xuất dữ liệu',
  CLAIMS: 'Gửi khiếu nại',
};

export function capabilityDisabled(capability: Capability) {
  return new CanonicalApiException(
    403,
    'CAPABILITY_DISABLED',
    `${LABELS[capability]} chưa được mở cho cửa hàng`,
    false,
    'Liên hệ quản trị nền tảng để mở tính năng',
    undefined,
    undefined,
    { capability }
  );
}

export function shopCapabilityStates(
  db: Reader,
  merchantId: string,
  scope?: object
): Promise<CapabilityState[]> {
  if (!scope) return effectiveCapabilities(db, merchantId);
  let byShop = perRequest.get(scope);
  if (!byShop) perRequest.set(scope, (byShop = new Map()));
  let states = byShop.get(merchantId);
  if (!states) {
    states = effectiveCapabilities(db, merchantId);
    byShop.set(merchantId, states);
    // A failed read is not cached, so a retry in the same request reads again.
    states.catch(() => byShop!.delete(merchantId));
  }
  return states;
}

export async function isCapabilityEnabled(
  db: Reader,
  merchantId: string | null | undefined,
  capability: Capability,
  scope?: object
): Promise<boolean> {
  if (!merchantId) return true;
  const states = await shopCapabilityStates(db, merchantId, scope);
  return states.find((s) => s.capability_id === capability)?.enabled ?? false;
}

/** Throws 403 CAPABILITY_DISABLED when the shop's effective capability is off. */
export async function requireCapability(
  db: Reader,
  merchantId: string | null | undefined,
  capability: Capability,
  scope?: object
): Promise<void> {
  if (!(await isCapabilityEnabled(db, merchantId, capability, scope)))
    throw capabilityDisabled(capability);
}

/** The `/me` view: capability id to effective on/off, every catalog entry present. */
export async function capabilityMap(
  db: Reader,
  merchantId: string,
  scope?: object
): Promise<Record<Capability, boolean>> {
  const states = await shopCapabilityStates(db, merchantId, scope);
  return Object.fromEntries(
    CAPABILITIES.map((id) => [id, states.find((s) => s.capability_id === id)?.enabled ?? false])
  ) as Record<Capability, boolean>;
}
