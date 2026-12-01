import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { ImportsController } from './imports.controller';
import { calls, importsFixture } from './imports-fixture.test';

test('COM-04-09: import errors carry the correlation ID and malformed input stops at the boundary', async () => {
  const seen: string[] = [];
  const service = new Proxy({}, { get: (_t, name: string) => async () => seen.push(name) });
  const controller = new ImportsController(service as any, {} as any);
  const req: any = { correlationId: 'corr-9', ip: '127.0.0.1', actorContext: { merchantId: 'm' } };
  const res: any = { status: () => res, json: (b: unknown) => b };
  await assert.rejects(controller.getImportDetail('not-a-uuid', req, res), {
    status: 404,
    code: 'IMPORT_NOT_FOUND',
  });
  const upload = (body: any, key?: string) => controller.uploadImport(body, key, req, res);
  const body = { template_type: 'branches', file_name: 'b.csv' };
  await assert.rejects(upload({ ...body, file_base64: '%%not-base64%%' }), {
    code: 'INVALID_BASE64',
  });
  await assert.rejects(upload({ ...body, content: 'a' }, 'k'.repeat(256)), { status: 400 });
  await assert.rejects(upload({ ...body, file_name: `${'a'.repeat(300)}.csv`, content: 'a' }), {
    status: 400,
  });
  assert.deepEqual(seen, []);

  const [Filter] = Reflect.getMetadata('__exceptionFilters__', ImportsController);
  let sent: any;
  const http = {
    getRequest: () => req,
    getResponse: () => ({ setHeader() {}, status: () => ({ json: (b: unknown) => (sent = b) }) }),
  };
  new Filter().catch(new CanonicalApiException(409, 'IDEMPOTENCY_CONFLICT', 'x'), {
    switchToHttp: () => http,
  } as any);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), {
    error: { code: 'IDEMPOTENCY_CONFLICT', message: 'x', retryable: false },
    meta: { correlation_id: 'corr-9' },
  });
});

test('COM-04-05: detail pages revision history and the issue export selects bounded pages', async () => {
  const f = importsFixture();
  const now = new Date();
  for (let i = 1; i <= 30; i++) {
    f.imports.rows.push({
      id: `imp-${i}`,
      merchant_id: f.merchantId,
      template_type: 'branches',
      status: 'STAGED',
      revision: i,
      created_at: now,
      updated_at: now,
    });
  }
  const detail = await f.service.getImportDetail('imp-30', f.merchantId);
  assert.equal(detail.data.revisions.length, 20);
  assert.equal(detail.data.revisions[0].revision, 30);
  await f.service.exportIssuesCsv('imp-30', f.merchantId);
  const exportReads = calls.filter((c) => c.model === 'row' && c.op === 'findMany').at(-1);
  assert.ok(exportReads);
  assert.ok(exportReads.args.take && exportReads.args.take <= 1000);
  assert.equal(exportReads.args.select?.raw_data, undefined);
  assert.equal(exportReads.args.select?.issues_json, true);
});
