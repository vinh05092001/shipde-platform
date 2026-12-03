import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { csvCell } from './bulk-export';
import { bulkFixture } from './bulk-fixture.test';

const exportCsv = { action: 'export_csv' as const };
const HEADER =
  'id,full_name,email_masked,phone_masked,role,status,store_scopes,warehouse_scopes,created_at';

async function exportCall(
  fixture: ReturnType<typeof bulkFixture>,
  ids: string[],
  key?: string,
  caller = fixture.owner
) {
  // execute() returns data without the CSV typing; the service adds csv for export_csv.
  const data = await fixture.execute(ids, { ...exportCsv, idempotency_key: key }, caller);
  return data as typeof data & { csv: string };
}

test('csvCell neutralizes formulas and escapes RFC 4180 fields', () => {
  for (const [input, expected] of [
    ['plain', 'plain'],
    ['=1+1', "'=1+1"],
    ['+84901', "'+84901"],
    ['-2', "'-2"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['  =cmd|x', "'  =cmd|x"],
    ['​=x', "'​=x"],
    ['＝SUM(A1)', "'＝SUM(A1)"],
    ['\tlead', "'\tlead"],
    ['a,b', '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ['line\r\nbreak', '"line\r\nbreak"'],
    ['=a,"b"', `"'=a,""b"""`],
    [null, ''],
  ] as const) {
    assert.equal(csvCell(input), expected, JSON.stringify(input));
  }
});

test('AC-COM-03-12 exports selected users as RFC 4180 CSV with masked contacts', async () => {
  const fixture = bulkFixture();
  const { staff, suspended, foreign, users, audits, batches } = fixture;
  staff.full_name = '=HYPERLINK("http://x","click")';
  suspended.full_name = 'Nguyễn, "Văn"\nA';
  const outside = { ...suspended, id: randomUUID(), store_scopes: ['south'] };
  users.push(outside);
  const missing = randomUUID();
  const data = await exportCall(fixture, [staff.id, suspended.id, foreign.id, missing]);

  assert.deepEqual(data.succeeded_ids, [staff.id, suspended.id]);
  assert.deepEqual(data.failed_ids, [foreign.id, missing]);
  assert.deepEqual(data.results[2].error, data.results[3].error);
  assert.equal(data.results[2].error?.code, 'ITEM_NOT_FOUND');
  assert.equal(data.results[0].data, undefined);
  assert.equal(data.is_partial_failure, true);
  const lines = data.csv.split('\r\n');
  assert.equal(lines[0], HEADER);
  assert.equal(
    lines[1],
    `${staff.id},"'=HYPERLINK(""http://x"",""click"")",u**r@example.invalid,090****567,OPS_CSKH,active,north,warehouse,2026-12-01T00:00:00.000Z`
  );
  assert.ok(data.csv.includes(`"Nguyễn, ""Văn""\nA"`));
  assert.ok(data.csv.endsWith('\r\n'));
  assert.doesNotMatch(data.csv, /0901234567|user@example|south/);
  assert.equal(lines.length, 4); // header, two rows (a quoted LF does not end a record), ''
  assert.equal(batches.length, 0);

  const scoped = await exportCall(fixture, [outside.id, staff.id], undefined, staff);
  assert.deepEqual(scoped.failed_ids, [outside.id]);
  assert.equal(scoped.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.equal(scoped.csv.split('\r\n').length, 3);

  assert.equal(audits.length, 2);
  assert.equal(audits[0].action, 'USERS_BULK_EXPORTED');
  assert.equal(audits[0].entity_id, data.batch_id);
  assert.deepEqual(audits[0].new_value, {
    exported_user_ids: [staff.id, suspended.id],
    row_count: 2,
    failure_count: 2,
    replay: false,
    correlation_id: null,
  });
  assert.doesNotMatch(JSON.stringify(audits), /example\.invalid|0901234567|HYPERLINK|Nguy/);
});

test('AC-COM-03-06 keyed replay rebuilds the CSV under the current scope, stores no rows', async () => {
  const fixture = bulkFixture();
  const { staff, suspended, owner, batches, audits } = fixture;
  const first = await exportCall(fixture, [staff.id, suspended.id], 'export-key-1');
  assert.equal(batches.length, 1);
  assert.doesNotMatch(JSON.stringify(batches[0].results), /"csv"|example\.invalid|Bulk user/);

  // The caller loses the branch of one user before the replay.
  owner.store_scopes = ['north-only'];
  staff.store_scopes = ['north-only'];
  staff.full_name = 'Renamed';
  const replay = await exportCall(fixture, [suspended.id, staff.id], 'export-key-1');
  assert.equal(replay.batch_id, first.batch_id);
  assert.deepEqual(replay.succeeded_ids, [staff.id]);
  assert.deepEqual(replay.failed_ids, [suspended.id]);
  assert.equal(replay.results[1].error?.code, 'SCOPE_FORBIDDEN');
  const lines = replay.csv.split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith(`${staff.id},Renamed,`));
  assert.equal(batches.length, 1);
  assert.equal(audits.length, 2);
  assert.equal((audits[1].new_value as { replay: boolean }).replay, true);
});

test('AC-COM-03-04 export without iam:manage_users is refused before any read', async () => {
  const fixture = bulkFixture(false);
  await assert.rejects(exportCall(fixture, [fixture.staff.id]), { code: 'FORBIDDEN' });
  assert.equal(fixture.audits.length, 0);
});
