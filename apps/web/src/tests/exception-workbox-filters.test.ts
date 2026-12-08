import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAccess } from '@/features/exceptions/access-check';
import {
  WorkboxError,
  type WorkboxFilters,
  decodeWorkbox,
  fetchWorkbox,
} from '@/features/exceptions/exceptions-api';
import {
  EMPTY_DRAFT,
  type RangeDraft,
  UNASSIGNED,
  draftOf,
  isFiltered,
  parseRanges,
  readWorkboxFilters,
  workboxParams,
} from '@/features/exceptions/filter-query';
import { ME_BODY, rolesBody } from './exception-access-fixtures';

// FEAT-EXC-02 Slice B2 (D16-D19): the screen's D12 filter controls, their query and the answer check.
const NONE: WorkboxFilters = { type: '', status: '' };
const SELF = ME_BODY.data.id;

const item = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  shipment_id: '22222222-2222-4222-8222-222222222222',
  tracking_code: 'GHN123',
  carrier_code: 'GHN',
  shipment_status: 'IN_TRANSIT',
  exception_type: 'DELIVERY_FAIL',
  status: 'OPEN',
  cod_amount: 100000,
  assigned_to: null,
  warehouse_id: null,
  branch_id: null,
  priority_score: 0,
  deadline_at: '2026-12-03T10:00:00Z',
  due_state: 'DUE_SOON',
  failed_attempts: 2,
  created_at: '2026-12-01T08:00:00Z',
  ...over,
});
const body = (items: unknown[]) => ({
  data: items,
  meta: { correlation_id: 'corr-1', page: 1, page_size: 50, evaluated_at: '2026-12-03T09:00:00Z' },
});
const draft = (over: Partial<RangeDraft>): RangeDraft => ({ ...EMPTY_DRAFT, ...over });

test('AC-EXC-02-12: every applied filter is sent once under its D12 name, in D18 order', () => {
  const all: WorkboxFilters = {
    type: 'DELIVERY_FAIL',
    status: 'OPEN',
    carrier_code: 'VIETTEL_POST',
    assigned_to: UNASSIGNED,
    due_state: 'OVERDUE',
    min_age_hours: 0,
    max_age_hours: 48,
    cod_min: 500000,
    cod_max: Number.MAX_SAFE_INTEGER,
    min_attempts: 1,
    max_attempts: 3,
  };
  assert.equal(
    workboxParams(all, 1, 50).toString(),
    'page=1&page_size=50&type=DELIVERY_FAIL&status=OPEN&carrier_code=VIETTEL_POST' +
      '&assigned_to=UNASSIGNED&due_state=OVERDUE&min_age_hours=0&max_age_hours=48' +
      '&cod_min=500000&cod_max=9007199254740991&min_attempts=1&max_attempts=3'
  );
  assert.equal(workboxParams(NONE, 2, 50).toString(), 'page=2&page_size=50');
  assert.equal(isFiltered(all), true);
  assert.equal(isFiltered(NONE), false);
  assert.equal(isFiltered({ ...NONE, min_attempts: 0 }), true, 'a 0 bound is still a filter');
  assert.deepEqual(
    draftOf({ ...NONE, cod_min: 0, max_attempts: 3 }),
    draft({ cod_min: '0', max_attempts: '3' })
  );
});

test('FEAT-COM-01: filters survive a shared link; unknown or invalid URL values are dropped', () => {
  const all: WorkboxFilters = {
    type: 'DELIVERY_FAIL',
    status: 'OPEN',
    carrier_code: 'GHN',
    warehouse_id: '44444444-4444-4444-8444-444444444444',
    assigned_to: UNASSIGNED,
    due_state: 'OVERDUE',
    max_age_hours: 168,
    cod_min: 0,
  };
  assert.deepEqual(readWorkboxFilters(workboxParams(all, 3, 50)), all);
  assert.deepEqual(readWorkboxFilters(new URLSearchParams('')), NONE);
  assert.deepEqual(
    readWorkboxFilters(
      new URLSearchParams(
        'type=NOPE&status=open&carrier_code=XYZ&due_state=LATE&warehouse_id=WH-1&assigned_to=bob'
      )
    ),
    NONE
  );
  // An inverted or malformed range applies no range at all, as the form would refuse it.
  assert.deepEqual(
    readWorkboxFilters(new URLSearchParams('cod_min=5&cod_max=4&max_age_hours=24')),
    NONE
  );
  assert.deepEqual(readWorkboxFilters(new URLSearchParams('max_age_hours=1e3')), NONE);
  assert.deepEqual(
    readWorkboxFilters(new URLSearchParams('assigned_to=' + SELF.toUpperCase())).assigned_to,
    SELF.toLowerCase()
  );
});

test('AC-EXC-02-12: ranges are read in canonical form; blank is no bound', () => {
  assert.deepEqual(parseRanges(EMPTY_DRAFT), { ranges: {}, invalid: [] });
  const read = parseRanges(
    draft({ min_age_hours: ' 007 ', cod_max: '9007199254740991', max_attempts: '1000' })
  );
  assert.deepEqual(read, {
    ranges: { min_age_hours: 7, cod_max: Number.MAX_SAFE_INTEGER, max_attempts: 1000 },
    invalid: [],
  });
  assert.equal(workboxParams({ ...NONE, ...read.ranges }, 1, 50).get('min_age_hours'), '7');
});

test('AC-EXC-02-13: a value the API would refuse, or a min above its max, is never applied', () => {
  for (const bad of ['-1', '1.5', '1e3', '+2', '1.000', '12a', '0x10'])
    assert.deepEqual(parseRanges(draft({ cod_min: bad })).invalid, ['cod_min'], bad);
  assert.deepEqual(parseRanges(draft({ max_age_hours: '87601' })).invalid, ['max_age_hours']);
  assert.deepEqual(parseRanges(draft({ min_attempts: '1001' })).invalid, ['min_attempts']);
  // 2^53 + 1 reads as 2^53, still past the bound: rounding never brings a value inside it.
  assert.deepEqual(parseRanges(draft({ cod_max: '9007199254740993' })).invalid, ['cod_max']);
  assert.deepEqual(parseRanges(draft({ cod_min: '5', cod_max: '4' })).invalid, ['cod_max']);
  assert.deepEqual(parseRanges(draft({ min_age_hours: '3', max_age_hours: '3' })).invalid, []);
});

test('AC-EXC-02-13: a row outside the applied filters fails the page (D19)', () => {
  const ok = (filters: WorkboxFilters, row: Record<string, unknown>) =>
    assert.notEqual(decodeWorkbox(body([item(row)]), 1, filters), null);
  const no = (filters: WorkboxFilters, row: Record<string, unknown>) =>
    assert.equal(decodeWorkbox(body([item(row)]), 1, filters), null);
  ok({ ...NONE, carrier_code: 'GHN' }, {});
  no({ ...NONE, carrier_code: 'GHTK' }, {});
  ok({ ...NONE, due_state: 'DUE_SOON' }, {});
  no({ ...NONE, due_state: 'OVERDUE' }, {});
  ok({ ...NONE, assigned_to: UNASSIGNED }, {});
  no({ ...NONE, assigned_to: UNASSIGNED }, { assigned_to: SELF });
  ok({ ...NONE, assigned_to: SELF }, { assigned_to: SELF.toUpperCase() });
  no({ ...NONE, assigned_to: SELF }, { assigned_to: null });
  ok({ ...NONE, cod_min: 100000, cod_max: 100000 }, {});
  no({ ...NONE, cod_min: 100001 }, {});
  no({ ...NONE, cod_max: 99999 }, {});
  ok({ ...NONE, min_attempts: 2, max_attempts: 2 }, {});
  no({ ...NONE, min_attempts: 3 }, {});
  no({ ...NONE, max_attempts: 1 }, {});
  // Age is the server's to judge at its own clock (D19): no browser re-check.
  ok({ ...NONE, min_age_hours: 87600 }, {});
});

test('AC-EXC-02-12, 13: the list request carries the filters; an outside row is an error with its code', async () => {
  const urls: URL[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(new URL(url));
    return Response.json(body([item({ carrier_code: 'JT' })]));
  }) as typeof fetch;
  const filters: WorkboxFilters = { ...NONE, carrier_code: 'GHN', min_attempts: 1 };
  const failed = await fetchWorkbox(
    'tok',
    filters,
    1,
    new AbortController().signal,
    () => {}
  ).catch((e: unknown) => e);
  assert.ok(failed instanceof WorkboxError);
  assert.equal(failed.kind, 'unavailable');
  assert.equal(failed.correlationId, 'corr-1');
  assert.equal(urls[0].search, '?page=1&page_size=50&carrier_code=GHN&min_attempts=1');
});

test('AC-EXC-02-12: an allowed access check names the signed-in user for "Tôi phụ trách"', async () => {
  globalThis.fetch = (async (url: string) =>
    Response.json(
      String(url).endsWith('/roles') ? rolesBody(['shipment:track_exceptions']) : ME_BODY
    )) as typeof fetch;
  const check = await loadAccess('tok', new AbortController().signal, () => () => {});
  assert.equal(check.answer, 'allowed');
  assert.equal(check.userId, SELF);
});
