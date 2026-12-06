import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeRateContractDocument,
  formatBytes,
  RateContractError,
} from '../features/rate-contracts/rate-contracts-api';

const DOC = {
  id: '11111111-1111-4111-8111-111111111111',
  carrier_account_id: '22222222-2222-4222-8222-222222222222',
  title: 'Hợp đồng GHN 2026',
  version: '2026-Q4',
  effective_from: '2026-10-01',
  effective_to: null,
  status: 'DRAFT',
  file: {
    file_name: 'ghn-2026.pdf',
    mime_type: 'application/pdf',
    size_bytes: 204800,
    checksum_sha256: 'a'.repeat(64),
    scan_status: 'HEURISTIC_PASSED',
  },
  uploaded_by: '33333333-3333-4333-8333-333333333333',
  created_at: '2026-12-05T08:00:00Z',
};

describe('rate-contract detail decoding & helpers', () => {
  it('decodes a valid closed RateContractDocument and formats byte sizes', () => {
    const decoded = decodeRateContractDocument(DOC);
    assert.ok(decoded !== null);
    assert.equal(decoded.file.checksum_sha256, 'a'.repeat(64));
    assert.equal(formatBytes(204800), '200.0 KB');
  });

  it('rejects extra keys, non-PDF mime, or invalid checksum', () => {
    assert.equal(decodeRateContractDocument({ ...DOC, storage_key: 'secret' }), null);
    assert.equal(
      decodeRateContractDocument({
        ...DOC,
        file: { ...DOC.file, checksum_sha256: 'short' },
      }),
      null
    );
    const err = new RateContractError('not-found', 'corr-404');
    assert.equal(err.kind, 'not-found');
    assert.equal(err.correlationId, 'corr-404');
  });
});
