import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeBillableEventsResult,
  validateStatementId,
} from '@/features/billable-events/billable-events-api';

const STATEMENT_ID = '11111111-1111-4111-8111-111111111111';

describe('billable-events-api', () => {
  it('validates statement UUID strictly', () => {
    assert.equal(validateStatementId(STATEMENT_ID), null);
    assert.notEqual(validateStatementId(''), null);
    assert.notEqual(validateStatementId('not-a-uuid'), null);
  });

  it('decodes billable events summary and rejects recorded > billed_waybills or unknown fields', () => {
    const res = decodeBillableEventsResult({
      statement_id: STATEMENT_ID,
      billed_waybills: 12,
      already_billed_waybills: 3,
      not_billable_rows: 4,
      recorded: 12,
    });
    assert.equal(res.recorded, 12);

    assert.throws(() =>
      decodeBillableEventsResult({
        statement_id: STATEMENT_ID,
        billed_waybills: 5,
        already_billed_waybills: 0,
        not_billable_rows: 0,
        recorded: 6,
      })
    );

    assert.throws(() =>
      decodeBillableEventsResult({
        statement_id: STATEMENT_ID,
        billed_waybills: 5,
        already_billed_waybills: 0,
        not_billable_rows: 0,
        recorded: 5,
        extra: true,
      })
    );
  });
});
