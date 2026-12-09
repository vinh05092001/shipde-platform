import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import type { RevisionLink } from './raw-import-lineage';
import { RawImportLineageService } from './raw-import-lineage.service';
import { rewriteRawImportPath } from './raw-import-path-guard';
import { readSupersedeBody, registerRawImportSupersedeReader } from './raw-import-supersede-body';

const SHOP = randomUUID();
const ctx = {
  actor: { merchantId: SHOP, userId: randomUUID(), role: 'ACCOUNTANT' } as any,
  correlationId: randomUUID(),
  clientIp: '203.0.113.9',
  permissions: new Set(['reconciliation:import_settlement_bank']) as ReadonlySet<string>,
};
const ALL = ['CARRIER_STATEMENT', 'BANK_STATEMENT', 'SOURCE_ORDER'];
type File = { id: string; merchant_id: string; source_type: string };

/** In-memory stand-in for the Prisma calls the service makes, with the same tenant filters. */
function harness(files: File[]) {
  const links: (RevisionLink & { merchant_id: string })[] = [];
  const audits: any[] = [];
  const own = (where: any) => (row: { merchant_id: string }) =>
    row.merchant_id === where.merchant_id;
  const client: any = {
    $queryRaw: async (_sql: TemplateStringsArray, merchant: string, a: string, b: string) =>
      files.filter((f) => f.merchant_id === merchant && (f.id === a || f.id === b)),
    rawSourceFile: {
      findFirst: async ({ where }: any) =>
        files.find((f) => f.id === where.id && own(where)(f)) ?? null,
    },
    rawSourceFileRevision: {
      findFirst: async ({ where }: any) =>
        links.find((l) => l.raw_source_file_id === where.raw_source_file_id && own(where)(l)) ??
        null,
      findMany: async ({ where }: any) => {
        const mine = links.filter(own(where));
        if (where.lineage_id) {
          return mine
            .filter((l) => l.lineage_id === where.lineage_id)
            .sort((x, y) => x.revision - y.revision);
        }
        const ids: string[] = where.OR[0].raw_source_file_id.in;
        return mine.filter(
          (l) => ids.includes(l.raw_source_file_id) || ids.includes(l.supersedes_raw_source_file_id)
        );
      },
      create: async ({ data }: any) => {
        links.push({ ...data, created_at: new Date() });
      },
    },
    auditLog: { create: async ({ data }: any) => audits.push(data) },
  };
  client.$transaction = (fn: (tx: unknown) => unknown) => fn(client);
  return { service: new RawImportLineageService(client), links, audits };
}

const carrier = (merchant_id = SHOP): File => ({
  id: randomUUID(),
  merchant_id,
  source_type: 'CARRIER_STATEMENT',
});

async function status(p: Promise<unknown>): Promise<[number, string]> {
  try {
    await p;
    return [200, 'OK'];
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: { code: string; fields?: { code: string }[] } };
    return [err.getStatus(), body.error.fields?.[0]?.code ?? body.error.code];
  }
}

test('AC-IMP-01-13 supersede writes one link and one audit row without a file name; replay writes none', async () => {
  const [a, b, c] = [carrier(), carrier(), carrier()];
  const h = harness([a, b, c]);
  const first = await h.service.supersede(a.id, b.id, ctx);
  assert.deepEqual([first.revision, first.is_current, first.replayed], [2, true, false]);
  assert.equal(first.lineage.current_raw_import_id, b.id);
  const second = await h.service.supersede(b.id.toUpperCase(), c.id, ctx);
  assert.deepEqual([second.revision, second.lineage.lineage_id], [3, a.id]);
  assert.equal(h.audits.length, 2);
  assert.equal(h.audits[0].action, 'RAW_IMPORT_SUPERSEDED');
  assert.equal(h.audits[0].entity_id, a.id);
  assert.deepEqual(h.audits[0].new_value, {
    replacement_raw_import_id: b.id,
    lineage_id: a.id,
    revision: 2,
  });
  assert.notEqual(h.audits[0].ip_address, ctx.clientIp);
  const replay = await h.service.supersede(a.id, b.id, ctx);
  assert.deepEqual([replay.replayed, replay.revision, replay.is_current], [true, 2, false]);
  assert.deepEqual([h.links.length, h.audits.length], [2, 2]);
});

test('AC-IMP-01-14/15 refusals and foreign files write nothing', async () => {
  const [a, b, c] = [carrier(), carrier(), carrier()];
  const foreign = carrier(randomUUID());
  const bank: File = { ...carrier(), source_type: 'BANK_STATEMENT' };
  const h = harness([a, b, c, foreign, bank]);
  await h.service.supersede(a.id, b.id, ctx);
  assert.deepEqual(await status(h.service.supersede(a.id, a.id, ctx)), [400, 'SAME_FILE']);
  assert.deepEqual(await status(h.service.supersede(a.id, c.id, ctx)), [
    409,
    'RAW_IMPORT_ALREADY_SUPERSEDED',
  ]);
  assert.deepEqual(await status(h.service.supersede(c.id, b.id, ctx)), [
    409,
    'RAW_IMPORT_ALREADY_IN_LINEAGE',
  ]);
  assert.deepEqual(await status(h.service.supersede(c.id, bank.id, ctx)), [
    409,
    'RAW_IMPORT_SOURCE_TYPE_MISMATCH',
  ]);
  assert.deepEqual(await status(h.service.supersede(c.id, foreign.id, ctx)), [
    404,
    'RAW_IMPORT_NOT_FOUND',
  ]);
  assert.deepEqual(await status(h.service.supersede(foreign.id, c.id, ctx)), [
    404,
    'RAW_IMPORT_NOT_FOUND',
  ]);
  assert.deepEqual(await status(h.service.supersede('invalid', c.id, ctx)), [
    404,
    'RAW_IMPORT_NOT_FOUND',
  ]);
  assert.deepEqual(await status(h.service.lineage(SHOP, foreign.id, ALL)), [
    404,
    'RAW_IMPORT_NOT_FOUND',
  ]);
  assert.deepEqual([h.links.length, h.audits.length], [1, 1]);
});

test('AC-IMP-01-15 the supersede body is set aside before 401/403 and read strictly afterwards', async () => {
  const handlers: any[] = [];
  registerRawImportSupersedeReader({ use: (fn: unknown) => handlers.push(fn) });
  const make = (body: string, headers: Record<string, string>) => {
    const req = Object.assign(new PassThrough(), {
      method: 'POST',
      url: `/api/v1/raw-imports/${randomUUID()}/supersede`,
      headers: { 'content-length': String(Buffer.byteLength(body)), ...headers },
    }) as unknown as BankBodyRequest & PassThrough;
    let passed = false;
    handlers[0](req, {}, () => (passed = true));
    assert.ok(passed);
    assert.equal(req.headers['content-length'], undefined);
    req.end(body);
    return req;
  };
  const id = randomUUID();
  const json = { 'content-type': 'application/json' };
  assert.deepEqual(
    await readSupersedeBody(make(JSON.stringify({ replacement_raw_import_id: id }), json)),
    {
      replacement_raw_import_id: id,
    }
  );
  assert.deepEqual(await status(readSupersedeBody(make('{"a":', json))), [400, 'INVALID_JSON']);
  assert.deepEqual(await status(readSupersedeBody(make('{}', { 'content-type': 'text/plain' }))), [
    400,
    'INVALID_JSON',
  ]);
  assert.deepEqual(await status(readSupersedeBody(make(`{"x":"${'0'.repeat(2048)}"}`, json))), [
    413,
    'TOO_LONG',
  ]);
  assert.equal(
    rewriteRawImportPath('/api/v1/raw-imports/%FF/supersede'),
    '/api/v1/raw-imports/invalid/supersede'
  );
  assert.equal(
    rewriteRawImportPath('/api/v1/raw-imports/%FF/lineage?x=1'),
    '/api/v1/raw-imports/invalid/lineage?x=1'
  );
});

test('AC-IMP-01-16 resolve hands FEAT-IMP-02 the cited revision; null for a foreign or malformed id', async () => {
  const [a, b] = [carrier(), carrier()];
  const foreign = carrier(randomUUID());
  const h = harness([a, b, foreign]);
  assert.deepEqual(await h.service.resolve(SHOP, a.id), {
    source_file_id: a.id,
    revision: 1,
    lineage_id: a.id,
    current_raw_import_id: a.id,
    superseded: false,
  });
  await h.service.supersede(a.id, b.id, ctx);
  assert.deepEqual(await h.service.resolve(SHOP, a.id), {
    source_file_id: a.id,
    revision: 1,
    lineage_id: a.id,
    current_raw_import_id: b.id,
    superseded: true,
  });
  const read = await h.service.lineage(SHOP, b.id, ALL);
  assert.deepEqual([read.revision, read.is_current, read.lineage.revisions.length], [2, true, 2]);
  assert.equal(await h.service.resolve(SHOP, foreign.id), null);
  assert.equal(await h.service.resolve(SHOP, 'not-a-uuid'), null);
});

test('P1-3 order files: hidden lineage and supersede without order:view + pii:unmask; 403 without order:view_create', async () => {
  const order = (): File => ({ ...carrier(), source_type: 'SOURCE_ORDER' });
  const [a, b] = [order(), order()];
  const h = harness([a, b]);
  const withPerms = (...codes: string[]) => ({
    ...ctx,
    permissions: new Set(['reconciliation:import_settlement_bank', ...codes]),
  });
  // FINANCE: import permission + order:view, no pii:unmask.
  assert.deepEqual(await status(h.service.supersede(a.id, b.id, withPerms('order:view'))), [
    404,
    'RAW_IMPORT_NOT_FOUND',
  ]);
  // ACCOUNTANT: may read order files but not create them.
  assert.deepEqual(
    await status(h.service.supersede(a.id, b.id, withPerms('order:view', 'pii:unmask'))),
    [403, 'FORBIDDEN']
  );
  assert.deepEqual([h.links.length, h.audits.length], [0, 0]);
  const owner = withPerms('order:view', 'pii:unmask', 'order:view_create');
  assert.equal((await h.service.supersede(a.id, b.id, owner)).revision, 2);
  const nonOrder = ['CARRIER_STATEMENT', 'BANK_STATEMENT'];
  assert.deepEqual(await status(h.service.lineage(SHOP, b.id, nonOrder)), [
    404,
    'RAW_IMPORT_NOT_FOUND',
  ]);
  assert.equal((await h.service.lineage(SHOP, b.id, ALL)).revision, 2);
});
