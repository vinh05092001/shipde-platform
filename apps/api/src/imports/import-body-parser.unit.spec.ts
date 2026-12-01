import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { AppConfig } from '@shipde/config';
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
  const max = 2 * 1024 * 1024;
  const used: { paths: string[]; handler: any }[] = [];
  registerImportUploadParser(
    { use: (paths: string[], handler: any) => used.push({ paths, handler }) },
    {
      MAX_IMPORT_FILE_SIZE_BYTES: max,
    } as AppConfig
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
  assert.equal((await parse(max)).file_base64.length, Math.ceil(max / 3) * 4);
  assert.equal((await parse(max * 2)).status, 413);
});
