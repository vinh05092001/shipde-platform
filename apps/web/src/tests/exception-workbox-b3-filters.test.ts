import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isFiltered,
  parseOptionalUuidFilter,
  workboxParams,
} from '../features/exceptions/filter-query';

const WH_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

describe('FEAT-EXC-02 Slice B3 warehouse_id and custom assigned_to filters', () => {
  it('validates and lowercases optional UUID filters and rejects invalid strings', () => {
    assert.equal(parseOptionalUuidFilter(''), null);
    assert.equal(parseOptionalUuidFilter('   '), null);
    assert.equal(parseOptionalUuidFilter(` ${WH_ID.toUpperCase()} `), WH_ID);
    assert.equal(parseOptionalUuidFilter('WH-CODE-01'), 'INVALID');
    assert.equal(parseOptionalUuidFilter('not-a-uuid'), 'INVALID');
  });

  it('includes warehouse_id and custom assigned_to in D12 query order and marks filtered state', () => {
    assert.equal(isFiltered({ type: '', status: '', warehouse_id: WH_ID }), true);

    const qs = workboxParams(
      {
        type: '',
        status: '',
        carrier_code: 'GHN',
        warehouse_id: WH_ID,
        assigned_to: OTHER_USER_ID,
      },
      1,
      50
    );
    assert.equal(
      qs.toString(),
      `page=1&page_size=50&carrier_code=GHN&warehouse_id=${WH_ID}&assigned_to=${OTHER_USER_ID}`
    );
  });
});
