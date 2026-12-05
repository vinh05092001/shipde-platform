import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLinkInput,
  buildUnlinkInput,
  decodeCarrierStatementLineMatch,
  decodeManualMatchQueuePage,
} from '../features/manual-match/manual-match-api';

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const LINE_ID = '33333333-3333-4333-8333-333333333333';
const MATCH_ID = '44444444-4444-4444-8444-444444444444';
const SHIPMENT_ID = '55555555-5555-4555-8555-555555555555';
const ACTOR_ID = '66666666-6666-4666-8666-666666666666';

describe('manual-match-api', () => {
  it('validates shipment UUID and D5 reason rules (3..500 chars, no disallowed controls)', () => {
    assert.deepEqual(buildLinkInput(SHIPMENT_ID, '  Khớp mã phụ HVC  '), {
      input: { shipment_id: SHIPMENT_ID, reason: 'Khớp mã phụ HVC' },
    });
    assert.equal('error' in buildLinkInput('bad-uuid', 'Hợp lệ'), true);
    assert.equal('error' in buildLinkInput(SHIPMENT_ID, 'ab'), true);
    assert.equal('error' in buildUnlinkInput('bad\u0085nel'), true);
    assert.deepEqual(buildUnlinkInput('Hủy do gán nhầm\nCập nhật lại'), {
      input: { reason: 'Hủy do gán nhầm\nCập nhật lại' },
    });
  });

  it('decodes queue pages respecting D12 out-of-scope shipment masking and rejects invalid shapes', () => {
    const page = decodeManualMatchQueuePage({
      import_id: IMPORT_ID,
      carrier_account_id: ACCOUNT_ID,
      state: 'LINKED',
      items: [
        {
          line_id: LINE_ID,
          row_number: 7,
          status: 'VALID',
          waybill: 'GHN112233',
          source_order_id: 'DH-7',
          batch_ref: 'B-1',
          reported_on: '2026-12-05',
          auto_match: { status: 'NO_MATCH', reason: 'NO_CANDIDATE' },
          active_match: {
            id: MATCH_ID,
            shipment_id: null,
            shipment_in_scope: false,
            link_reason: 'HVC đổi mã',
            linked_by: ACTOR_ID,
            linked_at: '2026-12-05T10:00:00.000Z',
          },
        },
      ],
      next_cursor: null,
    });
    assert.equal(page.items[0].active_match?.shipment_in_scope, false);
    assert.equal(page.items[0].active_match?.shipment_id, null);

    assert.throws(() =>
      decodeManualMatchQueuePage({
        import_id: IMPORT_ID,
        carrier_account_id: ACCOUNT_ID,
        state: 'LINKED',
        items: [
          {
            line_id: LINE_ID,
            row_number: 7,
            status: 'VALID',
            waybill: 'GHN112233',
            source_order_id: null,
            batch_ref: null,
            reported_on: null,
            auto_match: null,
            active_match: {
              id: MATCH_ID,
              shipment_id: SHIPMENT_ID,
              shipment_in_scope: false,
              link_reason: 'leaked',
              linked_by: ACTOR_ID,
              linked_at: '2026-12-05T10:00:00.000Z',
            },
          },
        ],
        next_cursor: null,
      })
    );

    const unlinked = decodeCarrierStatementLineMatch({
      id: MATCH_ID,
      line_id: LINE_ID,
      import_id: IMPORT_ID,
      carrier_account_id: ACCOUNT_ID,
      shipment_id: SHIPMENT_ID,
      status: 'UNLINKED',
      link_reason: 'Khớp ban đầu',
      linked_by: ACTOR_ID,
      linked_at: '2026-12-05T10:00:00.000Z',
      unlink_reason: 'Gán nhầm',
      unlinked_by: ACTOR_ID,
      unlinked_at: '2026-12-05T10:05:00.000Z',
    });
    assert.equal(unlinked.status, 'UNLINKED');
  });
});
