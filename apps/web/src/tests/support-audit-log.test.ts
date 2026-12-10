import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSupportAuditQuery,
  fetchSupportAuditLogs,
  mergeAuditItems,
  validateSupportAuditFilters,
  type AuditEntry,
} from '../features/support-audit-log/support-audit-log-api';

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_1 = '22222222-2222-4222-8222-222222222222';
const EVENT_2 = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

function makeEntry(id: string): AuditEntry {
  return {
    id,
    occurred_at: '2026-12-06T01:00:00Z',
    action: 'BRANCH_DEACTIVATED',
    entity_type: 'Branch',
    entity_id: SHOP_ID,
    actor_user_id: ACTOR_ID,
    before: { status: 'ACTIVE' },
    after: { status: 'INACTIVE' },
    protected_changes: false,
  };
}

describe('FEAT-ADM-03 Slice B2 support-audit-log-api', () => {
  it('converts Vietnam local times to RFC 3339 and rejects invalid fields and ranges', () => {
    const valid = validateSupportAuditFilters({
      entity_type: 'auth/login',
      action: 'carrier.connect.accepted',
      from: '2026-12-01T00:00',
      to: '2026-12-06T23:59:59',
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      const qs = buildSupportAuditQuery(valid.filters, 'cursor-1');
      assert.equal(qs.get('limit'), '25');
      assert.equal(qs.get('entity_type'), 'auth/login');
      assert.equal(qs.get('action'), 'carrier.connect.accepted');
      assert.equal(qs.get('from'), '2026-12-01T00:00:00+07:00');
      assert.equal(new Date(qs.get('from')!).toISOString(), '2026-11-30T17:00:00.000Z');
      assert.equal(qs.get('to'), '2026-12-06T23:59:59+07:00');
      assert.equal(qs.get('cursor'), 'cursor-1');
    }

    const badInverted = validateSupportAuditFilters({
      entity_type: '',
      action: '',
      from: '2026-12-06T12:00:00',
      to: '2026-12-06T12:00',
    });
    assert.equal(badInverted.ok, false);
    if (!badInverted.ok) {
      assert.equal(badInverted.rangeInverted, true);
      assert.deepEqual(badInverted.invalidFields, ['to']);
    }

    const badFields = validateSupportAuditFilters({
      entity_type: 'a'.repeat(65),
      action: 'carrier..connect',
      from: '2026-02-30T00:00',
      to: 'not-a-date',
    });
    assert.equal(badFields.ok, false);
    if (!badFields.ok) {
      assert.deepEqual(badFields.invalidFields, ['entity_type', 'action', 'from', 'to']);
    }
  });

  it('rejects non-UUID merchantId before making any network request and classifies 403 SUPPORT_ACCESS_REQUIRED vs FORBIDDEN', async () => {
    let called = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      called = true;
      throw new Error('should not fetch');
    }) as typeof fetch;

    try {
      const invalidShop = await fetchSupportAuditLogs(
        'tok',
        'not-a-uuid',
        { entityType: null, action: null, from: null, to: null },
        null
      );
      assert.equal(invalidShop.kind, 'invalid_shop');
      assert.equal(called, false);

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: {
              code: 'SUPPORT_ACCESS_REQUIRED',
              message: 'raw-secret-message',
              retryable: false,
            },
            meta: { correlation_id: 'corr-consent-1' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const consentRes = await fetchSupportAuditLogs(
        'tok',
        SHOP_ID,
        { entityType: null, action: null, from: null, to: null },
        null
      );
      assert.deepEqual(consentRes, {
        kind: 'consent_required',
        correlationId: 'corr-consent-1',
      });

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: false,
            error: { code: 'FORBIDDEN', message: 'nope', retryable: false },
            meta: { correlation_id: 'corr-forbid-1' },
          }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const forbiddenRes = await fetchSupportAuditLogs(
        'tok',
        SHOP_ID,
        { entityType: null, action: null, from: null, to: null },
        null
      );
      assert.deepEqual(forbiddenRes, {
        kind: 'forbidden',
        correlationId: 'corr-forbid-1',
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('decodes closed AuditLogListResponse, rejects extra keys, and deduplicates merged pages', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { items: [makeEntry(EVENT_1)], next_cursor: 'cur-2' },
            meta: { correlation_id: 'corr-ok-1' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const okRes = await fetchSupportAuditLogs(
        'tok',
        SHOP_ID,
        { entityType: null, action: null, from: null, to: null },
        null
      );
      assert.equal(okRes.kind, 'ok');
      if (okRes.kind === 'ok') {
        assert.equal(okRes.page.items.length, 1);
        assert.equal(okRes.page.nextCursor, 'cur-2');
      }

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { items: [{ ...makeEntry(EVENT_1), extra_field: 'bad' }], next_cursor: null },
            meta: { correlation_id: 'corr-bad-1' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const offContract = await fetchSupportAuditLogs(
        'tok',
        SHOP_ID,
        { entityType: null, action: null, from: null, to: null },
        null
      );
      assert.equal(offContract.kind, 'unavailable');

      const merged = mergeAuditItems(
        [makeEntry(EVENT_1)],
        [makeEntry(EVENT_1), makeEntry(EVENT_2)]
      );
      assert.deepEqual(
        merged.map((e) => e.id),
        [EVENT_1, EVENT_2]
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
