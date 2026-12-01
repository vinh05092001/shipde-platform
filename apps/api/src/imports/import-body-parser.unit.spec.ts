import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { ImportsController } from './imports.controller';
import { registerImportUploadParser } from './import-body-parser';

function jsonRequest(body: string) {
  const req: any = Readable.from([Buffer.from(body)]);
  req.headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
  };
  return req;
}

test('COM-04-02: the upload route accepts a JSON body for a file at the configured limit', async () => {
  const max = 10 * 1024 * 1024;
  const used: { paths: string[]; handler: any }[] = [];
  registerImportUploadParser(
    { use: (paths: string[], handler: any) => used.push({ paths, handler }) },
    {
      MAX_IMPORT_FILE_SIZE_BYTES: max,
    }
  );
  const [{ paths, handler }] = used;
  assert.deepEqual(paths, ['/api/v1/imports/upload', '/imports/upload']);
  assert.notEqual(handler.name, 'jsonParser', 'must not displace the global JSON parser');
  const parse = (bytes: number) =>
    new Promise<any>((resolve) => {
      const file = Buffer.alloc(bytes, 'a').toString('base64');
      const req = jsonRequest(JSON.stringify({ template_type: 'branches', file_base64: file }));
      handler(req, {}, (err?: any) => resolve(err ?? req.body));
    });
  let received: Buffer | undefined;
  const controller = new ImportsController(
    {
      uploadAndProcess: async (_tenant: string, _actor: unknown, _dto: unknown, bytes: Buffer) => {
        received = bytes;
        return { statusCode: 202 };
      },
    } as never,
    {} as never
  );
  const res: any = { status: () => res, json: () => res };
  await controller.uploadImport(
    await parse(max),
    undefined,
    { actorContext: {}, headers: {} } as any,
    res
  );
  assert.ok(received?.equals(Buffer.alloc(max, 'a')));
});

test('COM-04-02/09: invalid JSON and transport oversize return correlated client errors', async () => {
  let handler: any;
  registerImportUploadParser(
    {
      use: (_paths, middleware) => {
        handler = middleware;
      },
    },
    { MAX_IMPORT_FILE_SIZE_BYTES: 12 }
  );
  for (const [body, status, code, chunked] of [
    ['{', 400, 'VALIDATION_ERROR', false],
    ['a'.repeat(70000), 413, 'FILE_TOO_LARGE', false],
    ['a'.repeat(70000), 413, 'FILE_TOO_LARGE', true],
  ] as const) {
    const req = jsonRequest(body);
    if (chunked) delete req.headers['content-length'];
    req.headers['x-correlation-id'] = 'corr-parser';
    const headers: Record<string, string> = {};
    let statusCode: number | undefined;
    const sent: any = await new Promise((resolve) => {
      const res = {
        setHeader: (name: string, value: string) => {
          headers[name.toLowerCase()] = value;
        },
        status: (value: number) => {
          statusCode = value;
          return res;
        },
        json: (payload: unknown) => resolve(JSON.parse(JSON.stringify(payload))),
      };
      handler(req, res, resolve);
    });
    assert.equal(statusCode, status);
    assert.equal(headers['x-correlation-id'], 'corr-parser');
    assert.equal(typeof sent.error.message, 'string');
    assert.deepEqual(sent, {
      error: { code, message: sent.error.message, retryable: false },
      meta: { correlation_id: 'corr-parser' },
    });
  }
});
