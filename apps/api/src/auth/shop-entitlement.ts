import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from './auth.service';

/** FEAT-ADM-06 D4: the platform capability catalog, in display order. */
export const CAPABILITIES = [
  'CARRIER_PERFORMANCE_READ',
  'COD_BANK_RECONCILIATION',
  'AUTO_ROUTING',
  'BULK_IMPORT',
  'DATA_EXPORT',
  'CLAIMS',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** FEAT-ADM-04's single capability; its routes and reader keep this default. */
export const capability = 'CARRIER_PERFORMANCE_READ' as const;

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value);
}

/** Keep the documented catalog identifier when a module rebuilds its HTTP error envelope. */
export function capabilityErrorFields(code: unknown, value: unknown): { capability?: Capability } {
  return code === 'CAPABILITY_DISABLED' && isCapability(value) ? { capability: value } : {};
}

export function unavailable() {
  return new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Không thể đọc quyền báo cáo', true);
}

export type CapabilityState = {
  capability_id: Capability;
  enabled: boolean;
  default_enabled: boolean;
  /** `explicit` only while an override is in force; a lapsed override reads as `default`. */
  source: 'default' | 'explicit';
  version: number;
  /** The stored override, kept visible after it lapses so the operator sees what happened. */
  override: { enabled: boolean; effective_until: string | null; lapsed: boolean } | null;
};

type Row = {
  id: string;
  default_enabled: boolean;
  assignments: { enabled: boolean; version: number; effective_until: Date | null }[];
};

function state(row: Row | undefined, id: Capability, now: Date): CapabilityState {
  if (!row || typeof row.default_enabled !== 'boolean') throw unavailable();
  const [assigned] = row.assignments;
  if (
    assigned &&
    (typeof assigned.enabled !== 'boolean' ||
      !Number.isInteger(assigned.version) ||
      assigned.version < 1)
  )
    throw unavailable();
  const until = assigned?.effective_until ?? null;
  const lapsed = until !== null && until.getTime() <= now.getTime();
  const inForce = assigned !== undefined && !lapsed;
  return {
    capability_id: id,
    enabled: inForce ? assigned.enabled : row.default_enabled,
    default_enabled: row.default_enabled,
    source: inForce ? 'explicit' : 'default',
    version: assigned?.version ?? 0,
    override: assigned
      ? { enabled: assigned.enabled, effective_until: until?.toISOString() ?? null, lapsed }
      : null,
  };
}

type Reader = Pick<Prisma.TransactionClient, 'productCapability'>;

/** Every catalog capability of one shop, read in the caller's snapshot. A missing row is a fault. */
export async function effectiveCapabilities(
  tx: Reader,
  merchant_id: string,
  now = new Date()
): Promise<CapabilityState[]> {
  const rows = (await tx.productCapability
    .findMany({
      where: { id: { in: [...CAPABILITIES] } },
      select: {
        id: true,
        default_enabled: true,
        assignments: {
          where: { merchant_id },
          select: { enabled: true, version: true, effective_until: true },
        },
      },
    })
    .catch(() => {
      throw unavailable();
    })) as Row[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return CAPABILITIES.map((id) => state(byId.get(id), id, now));
}

/** One capability of one shop; FEAT-ADM-04 callers pass no capability. */
export async function effectiveAccess(
  tx: Reader,
  merchant_id: string,
  id: Capability = capability,
  now = new Date()
): Promise<CapabilityState> {
  const row = (await tx.productCapability
    .findUnique({
      where: { id },
      select: {
        id: true,
        default_enabled: true,
        assignments: {
          where: { merchant_id },
          select: { enabled: true, version: true, effective_until: true },
        },
      },
    })
    .catch(() => {
      throw unavailable();
    })) as Row | null;
  return state(row ?? undefined, id, now);
}
