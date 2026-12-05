import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csv, importsFixture } from './imports-fixture.test';

const VALID = 'BR-1,Branch One,active,true,An,0901234567,1 Le Loi,Ben Nghe,Quan 1,HCM';
const WAREHOUSE_HEADER =
  'code,name,status,is_default,contact_name,contact_phone,address_line,ward,district,city';
const VALID_WAREHOUSE =
  'WH-01,Kho Tân Bình,active,false,Quản lý kho,0901234567,1 Lê Lợi,,Tân Bình,HCM';

test('COM-04-01/03/05: warehouses stage and keep their own revision history and row issues', async () => {
  const { service, upload, merchantId, actor, branches } = importsFixture();
  const template = service.getTemplate('warehouses');
  assert.equal(template.buffer.toString('utf8').split('\r\n')[0], WAREHOUSE_HEADER);
  const branch = await upload(csv(VALID));
  const uploadWarehouses = (...records: string[]) =>
    upload(Buffer.from([WAREHOUSE_HEADER, ...records].join('\n')), { template: 'warehouses' });
  const invalid = await uploadWarehouses(
    VALID_WAREHOUSE,
    'WH-02,Kho thiếu liên hệ,active,false,,0901234567,1 Lê Lợi,,Tân Bình,HCM'
  );
  assert.equal(invalid.record.status, 'BLOCKED');
  const rows = await service.listImportRows(invalid.record.id, merchantId, { status: 'ERROR' });
  assert.equal(rows.meta.total, 1);
  assert.equal(rows.data[0].scope_identifier, 'WH-02');
  assert.equal(rows.data[0].issues[0].field, 'contact_name');
  const valid = await uploadWarehouses(VALID_WAREHOUSE);
  assert.equal(valid.record.status, 'STAGED');
  assert.equal(valid.record.revision, 2);
  const warehouseList = await service.listImports(merchantId, { template_type: 'warehouses' });
  assert.deepEqual(
    warehouseList.data.map(({ id }) => id),
    [valid.record.id, invalid.record.id]
  );
  const branchList = await service.listImports(merchantId, {});
  assert.deepEqual(
    branchList.data.map(({ id }) => id),
    [branch.record.id]
  );
  const detail = await service.getImportDetail(valid.record.id, merchantId);
  assert.equal(detail.data.import.template_type, 'warehouses');
  await assert.rejects(() => service.getImportDetail(valid.record.id, 'other-merchant'));
  await assert.rejects(() => service.promoteImport(valid.record.id, actor, 'warehouse-preview'));
  assert.deepEqual(branches.rows, []);
});

test('COM-04-03: invalid keys, missing scopes and bad formats block the import with per-row issues', async () => {
  const { service, upload, merchantId } = importsFixture();
  const { record } = await upload(
    csv(
      VALID,
      ',No Code,active,false,Binh,0901234568,2 Le Loi,Ben Nghe,Quan 1,HCM',
      'B!,Bad Key,active,false,Chi,0901234569,3 Le Loi,Ben Nghe,Quan 1,HCM',
      'BR-4,Bad Phone,active,false,Dung,12345,4 Le Loi,Ben Nghe,Quan 1,HCM'
    )
  );
  assert.equal(record.status, 'BLOCKED');
  const rows = await service.listImportRows(record.id, merchantId, { status: 'ERROR' });
  assert.deepEqual(
    rows.data.map((r) => [r.row_number, r.issues.map((i: any) => [i.code, i.severity])]),
    [
      [2, [['MISSING_SCOPE_IDENTIFIER', 'BLOCKING']]],
      [3, [['INVALID_SCOPE_IDENTIFIER', 'BLOCKING']]],
      [4, [['INVALID_PHONE_FORMAT', 'BLOCKING']]],
    ]
  );
});

test('COM-04-04: missing optional data is a WARNING and the import still stages', async () => {
  const { service, upload, merchantId } = importsFixture();
  const { record } = await upload(csv('BR-1,Branch One,active,true,An,,1 Le Loi,,Quan 1,HCM'));
  assert.equal(record.status, 'STAGED');
  const [row] = (await service.listImportRows(record.id, merchantId, {})).data;
  assert.equal(row.status, 'WARNING');
  assert.deepEqual(
    row.issues.map((i: any) => [i.field, i.code, i.severity]),
    [
      ['contact_phone', 'DATA_INCOMPLETE', 'WARNING'],
      ['ward', 'DATA_INCOMPLETE', 'WARNING'],
    ]
  );
  assert.equal(row.normalized_data.ward, null);
});

test('COM-04-05: control totals match the durable row breakdown, rows paginate and issues export', async () => {
  const { service, upload, merchantId } = importsFixture();
  const { record } = await upload(
    csv(
      VALID,
      '',
      'BR-2,Branch Two,active,false,Binh,,2 Le Loi,Ben Nghe,Quan 1,HCM',
      'BR-3,X,active,false,Chi,0901234569,3 Le Loi,Ben Nghe,Quan 1,HCM'
    )
  );
  const totals = { total_rows: 3, valid_rows: 1, error_rows: 1, warning_rows: 1 };
  assert.deepEqual(record.control_totals, totals);
  assert.equal(record.header_mapping.mapping_version, 1);
  assert.equal(record.header_mapping.normalization_version, 1);
  const detail = await service.getImportDetail(record.id, merchantId);
  assert.equal(detail.data.preview_rows.length, totals.total_rows);
  assert.deepEqual(detail.data.import.header_mapping, record.header_mapping.columns);
  record.header_mapping = record.header_mapping.columns; // Previously stored unversioned mapping.
  const legacy = await service.getImportDetail(record.id, merchantId);
  assert.deepEqual(legacy.data.mapping, detail.data.mapping);
  for (const status of ['VALID', 'ERROR', 'WARNING']) {
    const count = detail.data.preview_rows.filter((r: any) => r.status === status).length;
    assert.equal(count, (totals as any)[`${status.toLowerCase()}_rows`]);
  }
  const page = await service.listImportRows(record.id, merchantId, { page: 2, limit: 2 });
  assert.deepEqual(page.meta, { correlation_id: '', total: 3, page: 2, limit: 2 });
  assert.deepEqual(
    page.data.map((r) => r.row_number),
    [4]
  );
  const report = await service.exportIssuesCsv(record.id, merchantId);
  assert.deepEqual(
    report
      .split('\r\n')
      .slice(1)
      .map((line) => line.split(',').slice(0, 5).join(',')),
    ['3,BR-2,WARNING,contact_phone,DATA_INCOMPLETE', '4,BR-3,ERROR,name,INVALID_LENGTH']
  );
});
