import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEMPLATE_DEFINITIONS } from './imports.constants';
import { validateImportRow } from './branch-row';
import { parseCsv } from './imports.parser';
import { csv, importsFixture } from './imports-fixture.test';

const ROW = 'BR-1,Branch One,active,true,An,0901234567,1 Le Loi,Ben Nghe,Quan 1,HCM';

test('COM-04-03: an over-long code is reported without a value that overflows scope_identifier', () => {
  const code = 'B'.repeat(65);
  const result = validateImportRow(
    TEMPLATE_DEFINITIONS.branches,
    2,
    { code },
    { code, name: 'Branch' },
    new Set()
  );
  assert.equal(result.status, 'ERROR');
  assert.equal(result.issues[0].code, 'INVALID_SCOPE_IDENTIFIER');
  assert.equal(result.scopeIdentifier, null);
  assert.equal(result.rawData.code, code);
});

test('COM-04-05: malformed CSV never loses a source row silently', () => {
  assert.throws(() => parseCsv('code,name\nBR-1,"unterminated'), /unterminated/i);
  assert.throws(() => parseCsv('code,notes,notes\nBR-1,,\n,keep,\nBR-3,,'), /duplicate/i);
  // The second record's only value sits under an empty header: it must survive as a row.
  const parsed = parseCsv('code,,name\nBR-1,,One\n,ghost,\nBR-3,,Three');
  assert.equal(parsed.rows.length, 3);
  assert.deepEqual({ ...parsed.rows[1] }, { code: '', name: '', __extra_1: 'ghost' });
});

test('COM-04-05: the issue report encodes untrusted cells as spreadsheet text', async () => {
  const f = importsFixture();
  const { record } = await f.upload(
    csv(ROW, 'BR-2,X,active,false,Binh,0901234568,2 Le Loi,P,Q,HCM')
  );
  const row = f.importRows.rows.find((r) => r.row_number === 2)!;
  row.scope_identifier = '=HYPERLINK("http://evil","x")';
  const report = await f.service.exportIssuesCsv(record.id, f.merchantId);
  assert.match(report, /"'=HYPERLINK\(""http:\/\/evil"",""x""\)"/);
  assert.doesNotMatch(report, /,"=HYPERLINK/);
});

test('COM-04-09: audit, issue report and diagnostics carry no submitted PII or internals', async (t) => {
  const logs = t.mock.method(console, 'error', () => {});
  const f = importsFixture();
  await f.upload(csv('BR-1,Branch One,active,true,An,0912-PII-99,1 Le Loi,Ben Nghe,Quan 1,HCM'), {
    name: 'nguyen-van-a-0901234567.csv',
  });
  const uploaded = f.audits.find((a) => a.action === 'IMPORT_UPLOADED');
  assert.equal(JSON.stringify(uploaded).includes('nguyen-van-a'), false);
  const report = await f.service.exportIssuesCsv(f.imports.rows[0].id, f.merchantId);
  assert.match(report, /INVALID_PHONE_FORMAT/);
  assert.equal(report.includes('0912-PII-99'), false);

  const g = importsFixture();
  g.storage.getObject = async () => {
    throw new Error('connect ECONNREFUSED 10.0.0.7:9000 bucket=private-imports');
  };
  const { record } = await g.upload(csv(ROW));
  assert.equal(logs.mock.calls.length, 1);
  for (const call of logs.mock.calls) {
    assert.doesNotMatch(
      call.arguments
        .map((value) => (value instanceof Error ? value.message : JSON.stringify(value)))
        .join(' '),
      /ECONNREFUSED|private-imports/
    );
  }
  assert.equal(record.status, 'VALIDATING');
  await assert.rejects(
    f.upload(csv(ROW), { name: 'private-name.csv', mime: 'unknown/type' }),
    (err: any) => {
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /private-name|unknown\/type/);
      return err.code === 'INVALID_FILE_TYPE';
    }
  );
});
