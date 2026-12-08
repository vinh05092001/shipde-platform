import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { queueSearch, readQueueParams } from '../features/expected-returns/expected-returns-api';

describe('expected returns queue filters in the URL', () => {
  it('defaults to page 1 and 50 parcels', () => {
    assert.deepEqual(readQueueParams(''), { page: 1, pageSize: 50 });
    assert.equal(queueSearch(1, 50), '');
  });

  it('round-trips page and page size', () => {
    const search = queueSearch(3, 20);
    assert.equal(search, '?page=3&page_size=20');
    assert.deepEqual(readQueueParams(search.slice(1)), { page: 3, pageSize: 20 });
  });

  it('ignores values outside the allowed set', () => {
    assert.deepEqual(readQueueParams('page=-2&page_size=7'), { page: 1, pageSize: 50 });
    assert.deepEqual(readQueueParams('page=1.5&page_size=100'), { page: 1, pageSize: 100 });
    assert.deepEqual(readQueueParams('page=abc'), { page: 1, pageSize: 50 });
  });
});
