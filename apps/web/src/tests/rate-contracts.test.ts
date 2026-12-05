import assert from 'node:assert/strict';
import {
  bytesToBase64,
  decodeRateContractDocument,
  formatBytes,
  hasPdfSignature,
} from '../features/rate-contracts/rate-contracts-api';

const VALID_DOC = {
  id: '11111111-1111-4111-8111-111111111111',
  carrier_account_id: '22222222-2222-4222-8222-222222222222',
  title: 'Phụ lục giá GHN Q4/2026',
  version: '2026-Q4-v1',
  effective_from: '2026-10-01',
  effective_to: '2026-12-31',
  status: 'DRAFT',
  file: {
    file_name: 'ghn-q4.pdf',
    mime_type: 'application/pdf',
    size_bytes: 2048,
    checksum_sha256: 'a'.repeat(64),
    scan_status: 'HEURISTIC_PASSED',
  },
  uploaded_by: '33333333-3333-4333-8333-333333333333',
  created_at: '2026-12-05T10:00:00.000Z',
};

// PDF signature & base64 encoding
const pdfBytes = new TextEncoder().encode('%PDF-1.7\nhello');
const txtBytes = new TextEncoder().encode('not-a-pdf');
assert.equal(hasPdfSignature(pdfBytes), true);
assert.equal(hasPdfSignature(txtBytes), false);
assert.equal(bytesToBase64(pdfBytes), Buffer.from(pdfBytes).toString('base64'));
assert.equal(formatBytes(512), '512 B');
assert.equal(formatBytes(2048), '2.0 KB');

// Valid closed-schema DTO
const decoded = decodeRateContractDocument(VALID_DOC);
assert.ok(decoded);
assert.equal(decoded.version, '2026-Q4-v1');

// Reject storage_key leakage, non-PDF MIME, bad checksum, extra keys
assert.equal(decodeRateContractDocument({ ...VALID_DOC, storage_key: 'leak' }), null);
assert.equal(
  decodeRateContractDocument({
    ...VALID_DOC,
    file: { ...VALID_DOC.file, mime_type: 'text/plain' },
  }),
  null
);
assert.equal(
  decodeRateContractDocument({
    ...VALID_DOC,
    file: { ...VALID_DOC.file, checksum_sha256: 'short' },
  }),
  null
);

console.log('rate-contracts decode tests passed');
