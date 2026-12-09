import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { maskFileName, sanitizeFileName } from './raw-import-input';
import { registerRawImportUploadParser } from './raw-import-body-parser';
import { RawImportsExceptionFilter } from './raw-imports-exception.filter';
import { RawImportsService } from './raw-imports.service';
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

for (const path of ['initial lookup', 'unique conflict'] as const) {
  test(`duplicate SOURCE_ORDER metadata requires read access after ${path}`, async () => {
    const input = {
      sourceType: 'SOURCE_ORDER' as const,
      fileName: 'retry.csv',
      contentType: 'text/csv',
      bytes: Buffer.from('order\n1'),
    };
    const held = {
      id: randomUUID(),
      source_type: input.sourceType,
      file_name: 'original.csv',
      uploaded_by_user_id: randomUUID(),
      created_at: new Date(),
    };
    const actor = { merchantId: randomUUID(), userId: randomUUID() };
    const writer = ['reconciliation:import_settlement_bank', 'order:view_create'];
    async function upload(...readPermissions: string[]) {
      let lookups = 0;
      const prisma = {
        rawSourceFile: {
          findUnique: async () => (++lookups === 1 && path === 'unique conflict' ? null : held),
        },
        $transaction: async () => {
          assert.equal(path, 'unique conflict');
          throw new Prisma.PrismaClientKnownRequestError('duplicate', {
            code: 'P2002',
            clientVersion: Prisma.prismaVersion.client,
          });
        },
      };
      const storage: Pick<StorageService, 'putObject'> = { putObject: async () => 'test-object' };
      const service = new RawImportsService(
        prisma as unknown as PrismaService,
        storage as StorageService,
        { MALWARE_SCANNER_ENABLED: true } as AppConfig
      );
      const ctx = {
        actor,
        permissions: new Set([...writer, ...readPermissions]),
        correlationId: CID,
        clientIp: '127.0.0.1',
      };
      return service.upload(input, ctx);
    }

    for (const permission of ['order:view', 'pii:unmask']) {
      await assert.rejects(upload(permission), (err: unknown) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.equal(err.getStatus(), 403);
        assert.equal(err.code, 'FORBIDDEN');
        const response = JSON.stringify(err.getResponse());
        assert.ok(!response.includes(held.file_name));
        assert.ok(!response.includes(held.uploaded_by_user_id));
        return true;
      });
    }
    const result = await upload('order:view', 'pii:unmask');
    assert.equal(result.duplicate, true);
    assert.equal(result.raw_import.id, held.id);
    assert.equal(result.raw_import.file_name, held.file_name);
    assert.equal(result.raw_import.uploaded_by_user_id, held.uploaded_by_user_id);
  });
}
