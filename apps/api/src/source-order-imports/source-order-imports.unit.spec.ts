import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  SOURCE_ORDER_PROFILE_PATH,
  isCsvMediaType,
  registerSourceOrderProfileReader,
} from './source-order-body-reader';
import { SourceOrderImportsController } from './source-order-imports.controller';
import { MAX_LISTED_ISSUES, profileSourceOrders } from './source-order-profile';

const HEADER =
  'source_order_id,expected_cod_vnd,carrier_code,waybill,delivery_status,status_as_of,delivered_on,declared_weight_g,fee_payer';
const csv = (...rows: string[]) => [HEADER, ...rows].join('\r\n');
const issueKeys = (p: ReturnType<typeof profileSourceOrders>) =>
  p.issues.map((i) => `${i.row}:${i.field}:${i.code}:${i.severity}`);

function fileErrorCode(text: string): string {
  try {
    profileSourceOrders(text);
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 400);
    const body = error.getResponse() as { error: { fields: { field: string; code: string }[] } };
    assert.equal(body.error.fields[0].field, 'content');
    return body.error.fields[0].code;
  }
  return 'ACCEPTED';
}

test('AC-IMP-03-01: a clean file is not blocked and reports completeness per canonical field', () => {
  const p = profileSourceOrders(
    [
      'Source_Order_ID,EXPECTED_COD_VND,carrier_code,waybill,delivery_status,status_as_of,delivered_on',
      'PCK-1,450000,vtp,VTP123,delivered,2026-12-01T10:15:00+07:00,2026-12-01',
      '',
      'PCK-2,0,,,,,',
    ].join('\n')
  );
  assert.equal(p.blocked, false);
  assert.deepEqual(
    [p.row_count, p.valid_row_count, p.warning_row_count, p.error_row_count],
    [2, 2, 0, 0]
  );
  assert.equal(p.expected_cod_total_vnd, 450000);
  const carrier = p.fields.find((f) => f.field === 'carrier_code');
  assert.deepEqual(carrier, {
    field: 'carrier_code',
    column_present: true,
    filled: 1,
    missing: 1,
    invalid: 0,
  });
  const weight = p.fields.find((f) => f.field === 'declared_weight_g');
  assert.deepEqual([weight?.column_present, weight?.missing], [false, 2]);
  assert.deepEqual(p.issues, []);
});

test('AC-IMP-03-02: invalid, dependent and duplicate cells are row issues that never echo values', () => {
  const p = profileSourceOrders(
    csv(
      'A-1,1.5,GHN,GHN1,IN_TRANSIT,2026-12-01T10:00:00Z,,800,SHOP',
      'A-2,"1,000",constructor,W-2,,,,,',
      'A-3,100,,W-3,DELIVERED,,2026-02-30,0,BOTH',
      'A-1,200,,,PICKED,2026-12-01T24:00:00Z,,,',
      'A-5,300,GHTK,G5,DELIVERED,2026-12-02T08:00:00.5Z,,,RECIPIENT',
      'A-6,400,,,,,,,,surplus'
    )
  );
  assert.equal(p.blocked, true);
  assert.deepEqual(issueKeys(p), [
    '1:expected_cod_vnd:INVALID:ERROR',
    '2:expected_cod_vnd:INVALID:ERROR',
    '2:carrier_code:INVALID:ERROR',
    '3:delivered_on:INVALID:ERROR',
    '3:declared_weight_g:INVALID:ERROR',
    '3:fee_payer:INVALID:ERROR',
    '3:carrier_code:REQUIRED:ERROR',
    '3:status_as_of:REQUIRED:ERROR',
    '4:status_as_of:INVALID:ERROR',
    '4:carrier_code:REQUIRED:ERROR',
    '4:waybill:REQUIRED:ERROR',
    '4:source_order_id:DUPLICATE:ERROR',
    '5:delivered_on:DATA_INCOMPLETE:WARNING',
    '6:row:EXTRA_CELLS:ERROR',
  ]);
  assert.deepEqual([p.valid_row_count, p.warning_row_count, p.error_row_count], [0, 1, 5]);
  // Only valid COD cells count: 100 + 200 + 300 + 400.
  assert.equal(p.expected_cod_total_vnd, 1000);
  const cod = p.fields.find((f) => f.field === 'expected_cod_vnd');
  assert.deepEqual([cod?.filled, cod?.invalid], [6, 2]);
  assert.equal(/constructor|1,000|BOTH|surplus/.test(JSON.stringify(p)), false);
});

test('AC-IMP-03-02: missing required values block and issues are capped with full counts', () => {
  const rows = Array.from({ length: MAX_LISTED_ISSUES + 5 }, (_, i) => `R${i},`);
  const p = profileSourceOrders(['source_order_id,expected_cod_vnd', ...rows].join('\n'));
  assert.equal(p.issues.length, MAX_LISTED_ISSUES);
  assert.equal(p.issue_count, MAX_LISTED_ISSUES + 5);
  assert.equal(p.issues_truncated, true);
  assert.equal(p.error_row_count, MAX_LISTED_ISSUES + 5);
});

test('AC-IMP-03-03: a file that is not template v1 is refused whole', () => {
  assert.equal(fileErrorCode('source_order_id,expected_cod_vnd,phone\nA,1,090'), 'UNKNOWN_COLUMN');
  assert.equal(fileErrorCode('source_order_id,waybill\nA,W'), 'MISSING_COLUMN');
  assert.equal(
    fileErrorCode('source_order_id,expected_cod_vnd,Source_Order_Id\nA,1,B'),
    'DUPLICATE_COLUMN'
  );
  assert.equal(fileErrorCode('source_order_id,expected_cod_vnd\n'), 'NO_ROWS');
  assert.equal(fileErrorCode(''), 'MISSING_COLUMN');
  assert.equal(fileErrorCode('source_order_id,expected_cod_vnd\n"A,1'), 'INVALID_CSV');
});

test('AC-IMP-03-03: only text/csv with an optional UTF-8 charset is read', () => {
  assert.equal(isCsvMediaType('text/csv'), true);
  assert.equal(isCsvMediaType('Text/CSV; charset="utf-8"'), true);
  assert.equal(isCsvMediaType('text/csv; charset=latin1'), false);
  assert.equal(isCsvMediaType('application/json'), false);
  assert.equal(isCsvMediaType(undefined), false);
});

test('AC-IMP-03-03: an unnamed header column is refused, not skipped', () => {
  assert.equal(fileErrorCode('source_order_id,expected_cod_vnd,,\nA,1,,'), 'UNKNOWN_COLUMN');
  assert.equal(fileErrorCode('source_order_id,,expected_cod_vnd\nA,,1'), 'UNKNOWN_COLUMN');
});

test('AC-IMP-03-02: once a shipment exists, carrier and waybill are both required', () => {
  const p = profileSourceOrders(
    csv(
      'S-1,100,,,CREATED,2026-12-01T10:00:00Z,,,',
      'S-2,100,GHN,,CREATED,2026-12-01T10:00:00Z,,,',
      'S-3,100,,,PICKED,2026-12-01T10:00:00Z,,,',
      'S-4,100,GHN,,,,,,',
      'S-5,100,GHN,G5,CREATED,2026-12-01T10:00:00Z,,,'
    )
  );
  assert.deepEqual(issueKeys(p), [
    '1:carrier_code:REQUIRED:ERROR',
    '1:waybill:REQUIRED:ERROR',
    '2:waybill:REQUIRED:ERROR',
    '3:carrier_code:REQUIRED:ERROR',
    '3:waybill:REQUIRED:ERROR',
  ]);
  assert.deepEqual([p.valid_row_count, p.error_row_count], [2, 3]);
});

test('AC-IMP-03-02: D4 formats accept every permitted waybill, timestamp and four-digit year', () => {
  const p = profileSourceOrders(
    [
      'source_order_id,expected_cod_vnd,carrier_code,waybill,delivery_status,status_as_of,created_on,delivered_on',
      'T-1,1,GHN,_123,IN_TRANSIT,2026-12-01T10:15:00.1234567890Z,0099-12-01,',
      'T-2,1,GHN,.a-b_,IN_TRANSIT,2026-12-01t10:15:00z,2026-12-01,',
      'T-3,1,GHN,W3,DELIVERED,0099-12-01T10:15:00+07:00,0001-01-01,0099-12-31',
      'T-4,1,GHN,-,IN_TRANSIT,2026-12-01T10:15:00.Z,0099-02-29,',
    ].join('\n')
  );
  assert.deepEqual(issueKeys(p), ['4:status_as_of:INVALID:ERROR', '4:created_on:INVALID:ERROR']);
});

test('AC-IMP-03-02: every later occurrence of an id is a duplicate, valid or not', () => {
  const p = profileSourceOrders(
    ['source_order_id,expected_cod_vnd', 'A B,1', 'A B,2', 'C,3', 'A B,4'].join('\n')
  );
  assert.deepEqual(issueKeys(p), [
    '1:source_order_id:INVALID:ERROR',
    '2:source_order_id:INVALID:ERROR',
    '2:source_order_id:DUPLICATE:ERROR',
    '4:source_order_id:INVALID:ERROR',
    '4:source_order_id:DUPLICATE:ERROR',
  ]);
  assert.equal(p.issue_count, 5);
});

/** Runs the route-scoped reader on a real HTTP request; `next` reports what the route would see. */
async function throughReader(body: Buffer, headers: Record<string, string>) {
  let reader: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | undefined;
  registerSourceOrderProfileReader({ use: (_path: string, fn: typeof reader) => (reader = fn) }, 8);
  const server = createServer((req, res) =>
    reader!(req, res, () => {
      const read = (req as { sourceOrderCsv?: { problem?: string } }).sourceOrderCsv;
      res.end(JSON.stringify({ routed: true, problem: read?.problem ?? null }));
    })
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${SOURCE_ORDER_PROFILE_PATH}`, {
      method: 'POST',
      headers,
      body,
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  } finally {
    server.close();
  }
}

test('AC-IMP-03-04: the reader defers every file problem to the route, after the access checks', async () => {
  const csvType = { 'content-type': 'text/csv' };
  for (const [body, headers, problem] of [
    [Buffer.from([0x41, 0xff]), csvType, 'not_utf8'],
    [Buffer.from('x'.repeat(9)), csvType, 'too_large'],
    [Buffer.from('{}'), { 'content-type': 'application/json' }, 'not_csv'],
    [Buffer.from('a,b'), csvType, null],
  ] as const) {
    assert.deepEqual(await throughReader(body, headers), {
      status: 200,
      body: { routed: true, problem },
    });
  }
});

test('AC-IMP-03-04: a platform admin or a session without a shop gets 403 before the file problem', async () => {
  const controller = new SourceOrderImportsController({} as never);
  const shop = randomUUID();
  const statusOf = async (role: string, merchantId: string | undefined, csvRead: unknown) => {
    try {
      await controller.profile({
        merchantId,
        actorContext: { userId: randomUUID(), merchantId: shop, role },
        sourceOrderCsv: csvRead as never,
      });
      return 200;
    } catch (error) {
      assert.ok(error instanceof CanonicalApiException);
      return `${error.getStatus()}:${error.code}`;
    }
  };
  const notUtf8 = { problem: 'not_utf8' };
  assert.equal(await statusOf('PLATFORM_ADMIN', shop, notUtf8), '403:FORBIDDEN');
  assert.equal(await statusOf('OWNER', undefined, notUtf8), '403:FORBIDDEN');
  assert.equal(await statusOf('OWNER', shop, notUtf8), '400:VALIDATION_ERROR');
  assert.equal(await statusOf('OWNER', shop, { problem: 'too_large' }), '413:PAYLOAD_TOO_LARGE');
});
