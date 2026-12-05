import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { declaresBody, isBodilessReadPath } from './resolve-body-guard';
import { parseUnmappedQueueQuery } from './unmapped-query';

test('AC-TRK-03-13 query defaults, bounds and carrier aliases', () => {
  assert.deepEqual(parseUnmappedQueueQuery({}).query, {
    carrierCode: null,
    page: 1,
    pageSize: 50,
  });
  assert.deepEqual(
    parseUnmappedQueueQuery({ carrier_code: 'JT_EXPRESS', page: '100000', page_size: '200' }).query,
    { carrierCode: 'JT', page: 100000, pageSize: 200 }
  );
  assert.equal(parseUnmappedQueueQuery({ carrier_code: 'GHTK' }).query?.carrierCode, 'GHTK');
});

test('AC-TRK-03-14 invalid, repeated and unknown parameters name fields only', () => {
  const cases: [Record<string, unknown>, string, string][] = [
    [{ page: '0' }, 'page', 'INVALID_FORMAT'],
    [{ page: '100001' }, 'page', 'INVALID_FORMAT'],
    [{ page: '01' }, 'page', 'INVALID_FORMAT'],
    [{ page: '1.5' }, 'page', 'INVALID_FORMAT'],
    [{ page: '+1' }, 'page', 'INVALID_FORMAT'],
    [{ page_size: '201' }, 'page_size', 'INVALID_FORMAT'],
    [{ page_size: ['10', '20'] }, 'page_size', 'INVALID_TYPE'],
    [{ carrier_code: 'ghn' }, 'carrier_code', 'INVALID_FORMAT'],
    [{ carrier_code: 'toString' }, 'carrier_code', 'INVALID_FORMAT'],
    [{ carrier_code: ['GHN', 'GHTK'] }, 'carrier_code', 'INVALID_TYPE'],
    [{ 'secret-0912345678': '1' }, 'query', 'UNKNOWN_FIELD'],
  ];
  for (const [query, field, code] of cases) {
    const { fields } = parseUnmappedQueueQuery(query);
    assert.deepEqual(
      fields?.map((f) => [f.field, f.code]),
      [[field, code]],
      JSON.stringify(query)
    );
    const text = JSON.stringify(fields);
    assert.ok(!text.includes('0912345678') && !text.includes('100001') && !text.includes('ghn'));
  }
});

test('AC-TRK-03-14 the route takes no body: the A1 guard covers the queue path', () => {
  for (const path of [
    '/api/v1/admin/tracking-status-mappings/unmapped-statuses',
    '/API/V1/ADMIN/TRACKING-STATUS-MAPPINGS/UNMAPPED-STATUSES/',
    '/api/v1/tracking/status-mappings/resolve',
  ]) {
    assert.equal(isBodilessReadPath(path), true, path);
  }
  // The publish command keeps its body; nearby paths are not swallowed.
  for (const path of [
    '/api/v1/admin/tracking-status-mappings/versions',
    '/api/v1/admin/tracking-status-mappings/unmapped-statuses/x',
    '/api/v1/admin/tracking-status-mappings/unmapped-statusesx',
  ]) {
    assert.equal(isBodilessReadPath(path), false, path);
  }
  assert.equal(declaresBody({ 'content-length': '00' }), false);
  assert.equal(declaresBody({ 'content-length': '2' }), true);
});
