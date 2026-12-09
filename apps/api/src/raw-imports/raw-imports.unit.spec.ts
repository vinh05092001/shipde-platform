import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { maskFileName, sanitizeFileName } from './raw-import-input';
import { registerRawImportUploadParser } from './raw-import-body-parser';
import { RawImportsExceptionFilter } from './raw-imports-exception.filter';
import {
  canReadSourceType,
  canWriteSourceType,
  readableSourceTypes,
} from './raw-import-source-access';

const CID = '6f1c2b8e-4a5d-4e7f-9a0b-1c2d3e4f5a6b';

function parser(limit: number) {
  const handlers: any[] = [];
  registerRawImportUploadParser(
    { use: (h: any) => handlers.push(h) },
    {
      MAX_IMPORT_FILE_SIZE_BYTES: limit,
    }
  );
  return handlers[0];
}

function call(handler: any, method: string, url: string, body: Buffer, type: string) {
  const req: any = Readable.from([body]);
  Object.assign(req, { method, url, headers: { 'content-type': type, 'x-correlation-id': CID } });
  return new Promise<{ next: boolean; req: any; status?: number; json?: any }>((resolve) => {
    const res: any = {
      setHeader: () => res,
      on: () => res,
      status: (status: number) => ({
        json: (json: any) => resolve({ next: false, req, status, json }),
      }),
    };
    handler(req, res, () => resolve({ next: true, req }));
  });
}

test('AC-IMP-01-08 sanitizes names, masks audit names, parses only the upload route, maps unknown errors', async () => {
  assert.equal(
    sanitizeFileName('C:\\Users\\a\\..\\sao ke\u0000  0912345678.csv'),
    'sao ke 0912345678.csv'
  );
  assert.equal(sanitizeFileName('../../etc/<x>.xlsx'), 'x.xlsx');
  assert.equal(sanitizeFileName('  \u0007 '), '');
  assert.equal(maskFileName('sao ke 0912345678 a.b@shop.vn 2026.csv'), 'sao ke **** *** ****.csv');

  const handle = parser(8);
  const ok = await call(
    handle,
    'POST',
    '/api/v1/raw-imports?source_type=X',
    Buffer.from('a,b'),
    'application/octet-stream'
  );
  assert.equal(ok.next, true);
  assert.deepEqual(ok.req.body, Buffer.from('a,b'));
  const big = await call(
    handle,
    'POST',
    '/api/v1/raw-imports',
    Buffer.alloc(9),
    'application/octet-stream'
  );
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'FILE_TOO_LARGE');
  assert.equal(big.json.meta.correlation_id, CID);
  for (const [method, url] of [
    ['POST', '/api/v1/raw-imports/x'],
    ['GET', '/api/v1/raw-imports'],
  ]) {
    const skipped = await call(handle, method, url, Buffer.alloc(9), 'application/octet-stream');
    assert.equal(skipped.next, true);
    assert.equal(skipped.req.body, undefined);
  }

  let sent: any;
  const res: any = {
    status: (s: number) => ((res.s = s), res),
    setHeader: () => res,
    end: (body: string) => (sent = { s: res.s, j: JSON.parse(body) }),
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId: 'c-2' }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new RawImportsExceptionFilter().catch(new Error('db password leaked'), host);
  assert.equal(sent.s, 500);
  assert.equal(sent.j.error.code, 'INTERNAL_ERROR');
  assert.equal(sent.j.meta.correlation_id, 'c-2');
  assert.doesNotMatch(JSON.stringify(sent.j), /password/);
});

test('P1-3 SOURCE_ORDER needs order:view + pii:unmask to read and order:view_create to write', () => {
  const finance = new Set(['reconciliation:import_settlement_bank', 'order:view']);
  const accountant = new Set([...finance, 'pii:unmask']);
  const owner = new Set([...accountant, 'order:view_create']);
  assert.deepEqual(readableSourceTypes(finance), ['CARRIER_STATEMENT', 'BANK_STATEMENT']);
  assert.deepEqual(readableSourceTypes(accountant), [
    'CARRIER_STATEMENT',
    'BANK_STATEMENT',
    'SOURCE_ORDER',
  ]);
  assert.equal(canReadSourceType(finance, 'SOURCE_ORDER'), false);
  assert.equal(canReadSourceType(finance, 'BANK_STATEMENT'), true);
  assert.equal(canWriteSourceType(accountant, 'SOURCE_ORDER'), false);
  assert.equal(canWriteSourceType(accountant, 'CARRIER_STATEMENT'), true);
  assert.equal(canWriteSourceType(owner, 'SOURCE_ORDER'), true);
});
