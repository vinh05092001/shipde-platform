import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { auditFixture, ID } from './audit-log-export.fixture';
import { validateCreateExportJobDto } from './exports.dto';

const rejects =
  (code: string, status = 403) =>
  (err: any) =>
    err.getStatus() === status && err.code === code;

afterEach(() => {
  delete process.env.EXPORT_MAX_ROWS;
});

test('AC-COM-05-01 AC-COM-05-07 an audit reader exports the shop log newest first in the list projection', async () => {
  const f = auditFixture();
  const { data } = await f.create();
  assert.equal(data.status, 'completed');
  assert.equal(data.resource, 'audit_logs');
  // Its own EXPORT_REQUESTED row is newest (D-A4b-6); shop-b's row never appears.
  assert.deepEqual(
    data.row_results?.slice(1).map((r) => r.entity_id),
    [ID(2), ID(1)]
  );
  assert.equal(data.total_rows, 3);
  const csv = (await f.download(data.id)).fileBuffer.toString('utf8');
  assert.ok(csv.includes('EXPORT_REQUESTED') && csv.includes(ID(1)) && !csv.includes(ID(3)));
  // Only the allowlisted status is disclosed; the phone and note are withheld (D-A4b-2).
  assert.ok(csv.includes('"{""status"":""DISABLED""}"'));
  assert.ok(!csv.includes('0912345678') && !csv.includes('Gọi'));
});

test('AC-COM-05-06 only a reader under the audit rule may create or list audit exports', async () => {
  const noGrant = auditFixture(['iam:manage_users']);
  await assert.rejects(noGrant.create(), rejects('FORBIDDEN'));
  // A non-owner without the * store scope cannot read the shop-wide log (D-A4b-1).
  const scoped = auditFixture(['audit:view'], { role: 'ACCOUNTANT', store_scopes: ['s-1'] });
  await assert.rejects(scoped.create(), rejects('FORBIDDEN'));
  await assert.rejects(
    scoped.service.listExportJobs(
      scoped.actor.merchantId,
      scoped.actor,
      { resource: 'audit_logs', status: null, limit: 25, cursor: null },
      'list'
    ),
    rejects('FORBIDDEN')
  );
  assert.equal(noGrant.jobs.length + scoped.jobs.length, 0);
  assert.equal(noGrant.queries.length + scoped.queries.length, 0, 'no audit row was read');
});

test('AC-COM-05-08 AC-COM-05-12 a reader without pii:unmask downloads the file and both events are audited', async () => {
  const grants = ['audit:view', 'pii:unmask'];
  const f = auditFixture(grants);
  // The creator holds pii:unmask, yet a phone typed into a filter must not reach the file.
  const { data } = await f.create({ action: 'Gọi 0987654321' });
  assert.ok(data.download_url);
  // The file holds no PII (D-A4b-4): a reader who lost pii:unmask may still download it.
  grants.pop();
  const file = await f.download(data.id);
  assert.equal(file.checksum.length, 64);
  const filtersLine = file.fileBuffer
    .toString('utf8')
    .split('\n')
    .find((line) => line.includes('# Filters:'));
  assert.ok(filtersLine?.includes('Gọi'), 'the filter metadata line is present');
  assert.ok(!filtersLine?.includes('0987654321'), 'the filter metadata is masked for every reader');
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['EXPORT_REQUESTED', 'EXPORT_DOWNLOADED']
  );
});

test('AC-COM-05-10 AC-COM-05-11 audit filters follow the list route rules', () => {
  const codes = (filters: Record<string, unknown>) =>
    validateCreateExportJobDto({ resource: 'audit_logs', format: 'csv', filters }).errors.map(
      (e) => `${e.field}:${e.code}`
    );
  assert.deepEqual(
    codes({
      entity_type: 'User',
      action: 'USER_UPDATED',
      from_date: '2026-12-01T00:00:00Z',
      to_date: '2026-12-02T00:00:00.000001+07:00',
      clamp: true,
    }),
    []
  );
  assert.deepEqual(codes({ role: 'OWNER', status: 'active' }), [
    'filters.role:UNSUPPORTED_FILTER',
    'filters.status:UNSUPPORTED_FILTER',
  ]);
  assert.deepEqual(codes({ entity_type: 'users; drop', action: 7 }), [
    'filters.action:INVALID_TYPE',
    'filters.entity_type:INVALID_FORMAT',
  ]);
  assert.deepEqual(codes({ from_date: '2026-02-30T00:00:00Z' }), [
    'filters.from_date:INVALID_DATE_TIME',
  ]);
  assert.deepEqual(
    codes({ from_date: '2026-12-02T00:00:00Z', to_date: '2026-12-02T07:00:00+07:00' }),
    ['filters.to_date:INVALID_RANGE']
  );
  const xlsx = validateCreateExportJobDto({ resource: 'audit_logs', format: 'xlsx' });
  assert.deepEqual(
    xlsx.errors.map((e) => e.code),
    ['UNSUPPORTED_FORMAT']
  );
});

test('AC-COM-05-01 filters reach the shared list query and the row ceiling applies (D-A4b-5)', async () => {
  process.env.EXPORT_MAX_ROWS = '1';
  const f = auditFixture();
  await assert.rejects(f.create(), rejects('EXPORT_LIMIT_EXCEEDED', 400));
  assert.equal(f.queries.length, 1, 'only the count ran');
  const { data } = await f.create({
    entity_type: 'User',
    from_date: '2026-12-01T00:00:00Z',
    clamp: true,
  });
  assert.equal(data.total_rows, 1);
  assert.match(String(data.metadata?.truncation_note), /giới hạn ở 1 bản ghi/);
  const page = f.queries.at(-1);
  assert.ok(page?.values.includes('User'));
  assert.ok(page?.values.includes(1_796_083_200n), 'from_date bound as whole epoch seconds');
});
