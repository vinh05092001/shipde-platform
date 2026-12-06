import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeCatalogDraft,
  decodeCatalogRow,
  isValidCatalogRevision,
  validateRowEditInput,
} from '@/features/admin-catalog-drafts/admin-catalog-drafts-api';

const ROW_ID = '11111111-1111-4111-8111-111111111111';

describe('admin-catalog-drafts-api', () => {
  it('validates CATALOG-YYYY-MM-DD real calendar dates and mappings disposition rules', () => {
    assert.equal(isValidCatalogRevision('CATALOG-2026-12-15'), true);
    assert.equal(isValidCatalogRevision('CATALOG-2026-02-30'), false);
    assert.equal(isValidCatalogRevision('2026-12-15'), false);

    assert.equal(
      validateRowEditInput({
        revision: 'CATALOG-2026-12-15',
        kind: 'mappings',
        rowId: ROW_ID,
        values: { disposition: 'UNMAPPED', canonical_code: null },
      }),
      null
    );
    assert.notEqual(
      validateRowEditInput({
        revision: 'CATALOG-2026-12-15',
        kind: 'mappings',
        rowId: ROW_ID,
        values: { disposition: 'UNMAPPED', canonical_code: 'IN_TRANSIT' },
      }),
      null
    );
  });

  it('decodes CarrierCatalogDraft and CarrierCatalogRow strictly and rejects invalid counts', () => {
    const draft = decodeCatalogDraft({
      catalog_revision: 'CATALOG-2026-12-15',
      source_revision: 'CATALOG-2026-10-31',
      status: 'DRAFT',
      counts: {
        carriers: 4,
        services: 12,
        statuses: 12,
        fee_components: 8,
        mappings: 32,
        unmapped_mappings: 2,
      },
    });
    assert.equal(draft.counts.mappings, 32);

    assert.throws(() =>
      decodeCatalogDraft({
        ...draft,
        counts: { ...draft.counts, unmapped_mappings: 33 },
      })
    );

    const row = decodeCatalogRow({
      catalog_revision: 'CATALOG-2026-12-15',
      kind: 'carriers',
      id: ROW_ID,
      values: { name: 'GHN Express', is_active: true },
    });
    assert.equal(row.values.name, 'GHN Express');
  });
});
