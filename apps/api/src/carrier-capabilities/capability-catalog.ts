/**
 * FEAT-CAR-06 capability vocabulary and catalog defaults (D2, D3). Pure: no database access.
 */
export const ENVIRONMENTS = ['sandbox', 'production'] as const;
export const SUPPORT = [
  'SUPPORTED',
  'UNSUPPORTED',
  'PARTNER_CONFIRMATION_REQUIRED',
  'TEMPORARILY_UNAVAILABLE',
] as const;
// Baseline "Evidence levels" table; never a weaker or stronger synonym.
export const EVIDENCE_LEVELS = [
  'VERIFIED_OFFICIAL',
  'VERIFIED_PARTNER',
  'COMMUNITY_INDICATION',
  'UNVERIFIED',
] as const;
export const SOURCES = [
  'CONNECTION_TEST',
  'CARRIER_CALL',
  'PARTNER_CONFIRMATION',
  'OFFICIAL_DOCUMENTATION',
] as const;
// Sources observed on the account itself; public documentation proves feasibility only (D4).
export const ACCOUNT_SOURCES: readonly string[] = [
  'CONNECTION_TEST',
  'CARRIER_CALL',
  'PARTNER_CONFIRMATION',
];
export const CATALOG_SOURCE = 'CATALOG_DEFAULT';
export const MATRIX_REF = 'CARRIER-CAPABILITY-MATRIX@2026-08-24';

export type Environment = (typeof ENVIRONMENTS)[number];
export type Support = (typeof SUPPORT)[number];
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];
export type Source = (typeof SOURCES)[number];

const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
// Carrier capability matrix rows, one letter per carrier in CARRIERS order (D3 mapping):
// O = official documentation, P = partner confirmation required, U = unverified.
const MATRIX = {
  ADDRESS_MAPPING: 'OOPP',
  SERVICEABILITY: 'OOPP',
  QUOTE: 'OOPP',
  EDD: 'OPPP',
  CREATE: 'OOPP',
  LOOKUP_BY_CLIENT_REF: 'OPPP',
  UPDATE: 'OPPP',
  CANCEL: 'OOPP',
  LABEL: 'OOPP',
  PICKUP: 'OPPP',
  TRACKING_POLL: 'OOPP',
  STATUS_WEBHOOK: 'OOPP',
  UPDATE_COD: 'OPPP',
  REDELIVERY: 'OPPP',
  RETURN: 'OPPP',
  SETTLEMENT_API: 'UUUU',
  CLAIM_TICKET: 'PPPP',
} as const;
// Probe capabilities (FEAT-CAR-04 D3) have no matrix row, so they appear only with evidence.
export const CAPABILITIES = ['AUTHENTICATE', 'SHOP_ACCESS', ...Object.keys(MATRIX)] as string[];

const LETTER: Record<string, { support: Support; evidence_level: EvidenceLevel }> = {
  O: { support: 'SUPPORTED', evidence_level: 'VERIFIED_OFFICIAL' },
  P: { support: 'PARTNER_CONFIRMATION_REQUIRED', evidence_level: 'UNVERIFIED' },
  U: { support: 'UNSUPPORTED', evidence_level: 'UNVERIFIED' },
};

export interface EvidenceRow {
  environment: string;
  capability: string;
  support: string;
  evidence_level: string;
  source: string;
  source_ref: string | null;
  observed_at: Date;
}

export interface CapabilityView {
  capability: string;
  support: Support;
  evidence_level: EvidenceLevel;
  source: Source | typeof CATALOG_SOURCE;
  source_ref: string | null;
  observed_at: string | null;
  verified_for_account: boolean;
}

/**
 * Account evidence for the account's own environment wins over the catalog default (D4); sandbox
 * evidence never describes a production account. Capability order is fixed.
 */
export function effectiveCapabilities(
  carrier: string,
  environment: string,
  rows: EvidenceRow[]
): CapabilityView[] {
  const column = CARRIERS.indexOf(carrier as (typeof CARRIERS)[number]);
  const own = new Map(
    rows.filter((r) => r.environment === environment).map((r) => [r.capability, r])
  );
  const views: CapabilityView[] = [];
  for (const capability of CAPABILITIES) {
    const row = own.get(capability);
    if (row) {
      const support = row.support as Support;
      const evidence_level = row.evidence_level as EvidenceLevel;
      views.push({
        capability,
        support,
        evidence_level,
        source: row.source as Source,
        source_ref: row.source_ref,
        observed_at: row.observed_at.toISOString(),
        verified_for_account:
          support === 'SUPPORTED' &&
          ACCOUNT_SOURCES.includes(row.source) &&
          (evidence_level === 'VERIFIED_OFFICIAL' || evidence_level === 'VERIFIED_PARTNER'),
      });
      continue;
    }
    const letters: string | undefined = MATRIX[capability as keyof typeof MATRIX];
    if (!letters || column < 0) continue;
    views.push({
      capability,
      ...LETTER[letters[column]],
      source: CATALOG_SOURCE,
      source_ref: MATRIX_REF,
      observed_at: null,
      verified_for_account: false,
    });
  }
  return views;
}
