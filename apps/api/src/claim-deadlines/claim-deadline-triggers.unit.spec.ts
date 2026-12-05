import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import {
  chooseVersion,
  readTriggers,
  type RecordedTrigger,
  type TriggerEvent,
  triggerMap,
} from './claim-deadline-triggers';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const SHIPMENT = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const at = (iso: string) => new Date(iso);
const version = (trigger_event: string, from: string, to: string | null, id = trigger_event) => ({
  id,
  trigger_event,
  effective_from: at(`${from}T00:00:00Z`),
  effective_to: to ? at(`${to}T00:00:00Z`) : null,
});
const recorded = (entries: [TriggerEvent, string][]) =>
  new Map<TriggerEvent, RecordedTrigger>(
    entries.map(([event, iso]) => [event, { at: at(iso), source: 'SHIPMENT_EVENT' }])
  );

test('AC-CLM-01-06 each event takes its instant and source from its own record', () => {
  const found = triggerMap({
    picked_up: at('2026-11-20T01:00:00Z'),
    delivered: at('2026-11-22T09:00:00Z'),
    return_received: at('2026-11-25T03:00:00Z'),
    statement_received: at('2026-11-28T08:00:00Z'),
  });
  assert.deepEqual(
    [...found].map(([event, t]) => [event, t.at.toISOString(), t.source]),
    [
      ['PICKED_UP', '2026-11-20T01:00:00.000Z', 'SHIPMENT_EVENT'],
      ['DELIVERED', '2026-11-22T09:00:00.000Z', 'SHIPMENT_EVENT'],
      ['RETURN_RECEIVED', '2026-11-25T03:00:00.000Z', 'RETURN_RECORD'],
      ['STATEMENT_RECEIVED', '2026-11-28T08:00:00.000Z', 'STATEMENT_IMPORT'],
    ]
  );
  // An event without a record has no instant; a shipment outside the shop gives no row at all.
  const partial = triggerMap({
    picked_up: at('2026-11-20T01:00:00Z'),
    delivered: null,
    return_received: null,
    statement_received: null,
  });
  assert.deepEqual([...partial.keys()], ['PICKED_UP']);
  assert.equal(triggerMap(undefined).size, 0);
});

test('AC-CLM-01-06 the record read is one statement pinned to the shop and the shipment', async () => {
  const seen: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      seen.push({ sql: strings.join('?'), values });
      return [];
    },
  } as unknown as Prisma.TransactionClient;
  const found = await readTriggers(tx, SHOP, SHIPMENT);
  assert.equal(found.size, 0);
  assert.equal(seen.length, 1);
  const { sql, values } = seen[0];
  assert.deepEqual(values, [SHIPMENT, SHOP]);
  assert.match(sql, /s\.merchant_id = \?::uuid/);
  assert.match(sql, /normalized_status = 'IN_TRANSIT'/);
  assert.match(sql, /normalized_status = 'DELIVERED'/);
  assert.match(sql, /r\.merchant_id = s\.merchant_id/);
  assert.match(
    sql,
    /i\.merchant_id = s\.merchant_id AND i\.carrier_account_id = s\.carrier_account_id/
  );
  assert.match(sql, /l\.waybill = s\.tracking_code AND l\.status <> 'ERROR'/);
});

test('AC-CLM-01-07 the version whose own event day it covers is chosen', () => {
  const versions = [
    version('DELIVERED', '2026-12-01', null, 'v-new'),
    version('DELIVERED', '2026-01-01', '2026-11-30', 'v-old'),
  ];
  // 2026-11-30T17:30Z is local 2026-12-01: the newer range holds it, the older does not.
  const choice = chooseVersion(versions, recorded([['DELIVERED', '2026-11-30T17:30:00Z']]));
  assert.equal(choice.kind, 'ONE');
  if (choice.kind === 'ONE') {
    assert.equal(choice.policy.id, 'v-new');
    assert.equal(choice.trigger.at.toISOString(), '2026-11-30T17:30:00.000Z');
  }
  const older = chooseVersion(versions, recorded([['DELIVERED', '2026-11-30T16:59:59.999Z']]));
  assert.equal(older.kind === 'ONE' && older.policy.id, 'v-old');
});

test('AC-CLM-01-09 unrecorded, uncovered and ambiguous choices are never guessed', () => {
  const delivered = [version('DELIVERED', '2026-12-01', null)];
  assert.equal(
    chooseVersion(delivered, recorded([['PICKED_UP', '2026-12-02T00:00:00Z']])).kind,
    'NOT_RECORDED'
  );
  assert.equal(
    chooseVersion(delivered, recorded([['DELIVERED', '2026-11-29T00:00:00Z']])).kind,
    'NOT_COVERED'
  );
  const two = [version('DELIVERED', '2026-12-01', null), version('PICKED_UP', '2026-11-01', null)];
  assert.equal(
    chooseVersion(
      two,
      recorded([
        ['DELIVERED', '2026-12-02T00:00:00Z'],
        ['PICKED_UP', '2026-11-30T00:00:00Z'],
      ])
    ).kind,
    'AMBIGUOUS'
  );
  // An event name outside the closed set never matches a recorded instant.
  assert.equal(
    chooseVersion([version('constructor', '2026-01-01', null)], new Map()).kind,
    'NOT_RECORDED'
  );
});
