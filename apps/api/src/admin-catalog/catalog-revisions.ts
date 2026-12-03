import type { CarrierCatalogRevisionSummary } from '@shipde/contracts';

/** D3: at most this many revisions per response; more sets meta.truncated. */
export const REVISION_LIMIT = 100;

export const COUNT_KEYS = [
  'carriers',
  'services',
  'statuses',
  'fee_components',
  'mappings',
  'unmapped_mappings',
] as const;

export type CountKey = (typeof COUNT_KEYS)[number];
export type RevisionCounts = Record<CountKey, number>;
export type RevisionGroup = { catalogRevision: string; _count: { _all: number } };

/**
 * D3: the database returns up to REVISION_LIMIT + 1 distinct revisions, newest identifier first.
 * Keep the first REVISION_LIMIT in that order and report whether any were left out. A row that is
 * not a non-empty string is dropped rather than echoed.
 */
export function revisionPage(rows: ReadonlyArray<{ catalog_revision: unknown }>): {
  revisions: string[];
  truncated: boolean;
} {
  const all = rows
    .map((row) => row.catalog_revision)
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  return { revisions: all.slice(0, REVISION_LIMIT), truncated: all.length > REVISION_LIMIT };
}

/**
 * D4: one closed summary per listed revision, in the listed order. A table without rows for a
 * revision counts 0; groups for revisions outside the page are ignored.
 */
export function summarizeRevisions(
  revisions: readonly string[],
  groups: Readonly<Record<CountKey, readonly RevisionGroup[]>>,
  liveRevision: string
): CarrierCatalogRevisionSummary[] {
  const counts = new Map<string, RevisionCounts>();
  for (const revision of revisions) {
    counts.set(revision, {
      carriers: 0,
      services: 0,
      statuses: 0,
      fee_components: 0,
      mappings: 0,
      unmapped_mappings: 0,
    });
  }
  for (const key of COUNT_KEYS) {
    for (const group of groups[key]) {
      const row = counts.get(group.catalogRevision);
      if (row) row[key] = group._count._all;
    }
  }
  return revisions.map((revision) => ({
    catalog_revision: revision,
    live: revision === liveRevision,
    counts: { ...(counts.get(revision) as RevisionCounts) },
  }));
}
