import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodePublishedVersion,
  decodeTrackingStatusResolution,
  decodeUnmappedStatus,
  validatePublishInput,
} from '@/features/tracking-status-mappings/tracking-status-mappings-api';

const VERSION_ID = '11111111-1111-4111-8111-111111111111';

describe('tracking-status-mappings-api', () => {
  it('validates publish payloads and rejects duplicate raw_status or blank provenance', () => {
    assert.equal(
      validatePublishInput({
        carrier_code: 'GHN',
        version: 'GHN-2026-12-06',
        source: 'GHN API Spec',
        evidence_ref: 'DOC-2026-12-06',
        entries: [{ raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' }],
      }),
      null
    );
    assert.notEqual(
      validatePublishInput({
        carrier_code: 'GHN',
        version: 'GHN-2026-12-06',
        source: 'GHN API Spec',
        evidence_ref: 'DOC-2026-12-06',
        entries: [
          { raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' },
          { raw_status: 'delivery_fail', canonical_status: 'RETURNING' },
        ],
      }),
      null
    );
    assert.notEqual(
      validatePublishInput({
        carrier_code: 'GHN',
        version: '   ',
        source: 'GHN API Spec',
        evidence_ref: 'DOC-2026-12-06',
        entries: [{ raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' }],
      }),
      null
    );
  });

  it('decodes MAPPED/UNMAPPED resolutions, unmapped queue rows, and published versions strictly', () => {
    const unmapped = decodeUnmappedStatus({
      carrier_code: 'GHTK',
      raw_status: '13',
      first_seen_at: '2026-12-05T10:00:00.000Z',
      last_seen_at: '2026-12-06T01:00:00.000Z',
      seen_count: 4,
      last_reason: 'RAW_STATUS_NOT_MAPPED',
      current: {
        carrier_code: 'GHTK',
        raw_status: '13',
        disposition: 'UNMAPPED',
        canonical_status: null,
        reason: 'RAW_STATUS_NOT_MAPPED',
        mapping_version: 'CAR-01-2026-10-31',
        effective_from: '0001-01-01T00:00:00.000Z',
        resolved_at: '2026-12-06T01:45:00.000Z',
      },
    });
    assert.equal(unmapped.current.canonical_status, null);

    const published = decodePublishedVersion({
      id: VERSION_ID,
      carrier_code: 'GHN',
      version: 'GHN-2026-12-06',
      effective_from: '2026-12-06T02:00:00.000Z',
      source: 'GHN Spec',
      evidence_ref: 'REF-1',
      entries: [{ raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' }],
      created_at: '2026-12-06T01:45:00.000Z',
    });
    assert.equal(published.entries.length, 1);

    assert.throws(() =>
      decodeTrackingStatusResolution({
        carrier_code: 'GHTK',
        raw_status: '13',
        disposition: 'UNMAPPED',
        canonical_status: 'IN_TRANSIT',
        reason: 'RAW_STATUS_NOT_MAPPED',
        mapping_version: null,
        effective_from: null,
        resolved_at: '2026-12-06T01:45:00.000Z',
      })
    );
  });
});
