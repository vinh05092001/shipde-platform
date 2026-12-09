import { CAPABILITIES, type Capability } from './shop-entitlement';

/**
 * FEAT-ADM-06 unit fixture: a `productCapability` delegate for mocked transactions. Every
 * capability is on until a test calls `disable`; `reset` restores the defaults.
 */
export function capabilityStore() {
  const off = new Set<Capability>();
  const reads: Capability[][] = [];
  return {
    disable: (...caps: Capability[]) => caps.forEach((c) => off.add(c)),
    reset: () => off.clear(),
    reads,
    findMany: async () => {
      reads.push([...off]);
      return CAPABILITIES.map((id) => ({
        id,
        default_enabled: true,
        assignments: off.has(id) ? [{ enabled: false, version: 1, effective_until: null }] : [],
      }));
    },
  };
}
