import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { csvCell, maskedName } from './bulk-export';
import { bulkFixture } from './bulk-fixture.test';

const exportCsv = { action: 'export_csv' as const };
const HEADER =
  'id,full_name_masked,email_masked,phone_masked,role,status,store_scopes,warehouse_scopes,created_at';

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

// Every Unicode Default_Ignorable_Code_Point (DerivedCoreProperties.txt) plus the format (Cf)
// characters outside it: the A3 guard skips all of them before it looks for a formula marker.
const IGNORABLE_RANGES: [number, number][] = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x0600, 0x0605],
  [0x061c, 0x061c],
  [0x06dd, 0x06dd],
  [0x070f, 0x070f],
  [0x0890, 0x0891],
  [0x08e2, 0x08e2],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x110bd, 0x110bd],
  [0x110cd, 0x110cd],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];

test('csvCell guards a formula after any leading default-ignorable or format character', () => {
  assert.equal(csvCell('͏=1+1'), "'͏=1+1");
  assert.equal(csvCell('\u{e0001}⁦­＋1'), "'\u{e0001}⁦­＋1");
  for (const [from, to] of IGNORABLE_RANGES) {
    for (let cp = from; cp <= to; cp++) {
      const lead = String.fromCodePoint(cp);
      for (const marker of ['=', '+', '-', '@', '＝']) {
        assert.equal(csvCell(`${lead}${marker}1`), `'${lead}${marker}1`, `U+${cp.toString(16)}`);
      }
    }
  }
  assert.equal(csvCell('a=1'), 'a=1');
  assert.equal(csvCell('é=1'), 'é=1');
});

test('maskedName keeps one initial per word and hides the rest', () => {
  assert.equal(maskedName('Nguyễn Văn An'), 'N*** V*** A***');
  assert.equal(maskedName('  \u{1d49c}lice  '), '\u{1d49c}***');
  assert.equal(maskedName(''), '');
  assert.equal(maskedName(null), '');
});

test('AC-COM-03-12 exports selected users as RFC 4180 CSV with masked PII', async () => {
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
    `${staff.id},'=***,u**r@example.invalid,090****567,OPS_CSKH,active,[REDACTED],[REDACTED],2026-12-01T00:00:00.000Z`
  );
  assert.ok(lines[2].startsWith(`${suspended.id},"N*** ""*** A***",`));
  assert.ok(data.csv.endsWith('\r\n'));
  assert.doesNotMatch(data.csv, /0901234567|user@example|south|north|HYPERLINK|Nguy|Văn/);
  assert.equal(lines.length, 4); // header, two rows, ''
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
  const { staff, suspended, users, batches, audits } = fixture;
  // A shop-wide manager, not the Owner: the system Owner is unscoped and never loses reach.
  const manager = { ...staff, id: randomUUID(), store_scopes: ['*'], warehouse_scopes: ['*'] };
  users.push(manager);
  const first = await exportCall(fixture, [staff.id, suspended.id], 'export-key-1', manager);
  assert.equal(batches.length, 1);
  assert.doesNotMatch(JSON.stringify(batches[0].results), /"csv"|example\.invalid|Bulk user/);

  // The caller loses the branch of one user before the replay.
  manager.store_scopes = ['north-only'];
  staff.store_scopes = ['north-only'];
  staff.full_name = 'Renamed';
  const replay = await exportCall(fixture, [suspended.id, staff.id], 'export-key-1', manager);
  assert.equal(replay.batch_id, first.batch_id);
  assert.deepEqual(replay.succeeded_ids, [staff.id]);
  assert.deepEqual(replay.failed_ids, [suspended.id]);
  assert.equal(replay.results[1].error?.code, 'SCOPE_FORBIDDEN');
  const lines = replay.csv.split('\r\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].startsWith(`${staff.id},R***,`));
  assert.equal(batches.length, 1);
  assert.equal(audits.length, 2);
  assert.equal((audits[1].new_value as { replay: boolean }).replay, true);
});

test('AC-COM-03-04 export without iam:manage_users is refused before any read', async () => {
  const fixture = bulkFixture(false);
  await assert.rejects(exportCall(fixture, [fixture.staff.id]), { code: 'FORBIDDEN' });
  assert.equal(fixture.audits.length, 0);
});
