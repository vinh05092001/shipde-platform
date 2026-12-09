import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  registerSourceOrderProfileReader,
  SOURCE_ORDER_STAGE_PATH,
} from './source-order-body-reader';
import { SourceOrderImportsController } from './source-order-imports.controller';
import {
  analyseForStaging,
  revisionFacts,
  ROW_CHUNK,
  stagedRow,
  stagingFileName,
} from './source-order-staging';
import { SourceOrderStagingService } from './source-order-staging.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = randomUUID();
const USER = randomUUID();
const FILE =
  'Source_Order_ID,expected_cod_vnd,carrier_code,waybill,delivery_status,status_as_of\r\n' +
  'P-1,450000,GHN,W1,DELIVERED,2026-12-01T10:00:00+07:00\r\n' +
  'P-2,1.5,,,,\r\n' +
  'P-3,0,,,,,secret-x\r\n';

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    const body = error.getResponse() as { error: { fields: { field: string; code: string }[] } };
    return `${error.getStatus()}:${body.error.fields[0].field}:${body.error.fields[0].code}`;
  }
  return 'ACCEPTED';
}

test('AC-IMP-03-05: every row is staged with its raw cells, hash, status and only valid canonical values', () => {
  const { profile, rows } = analyseForStaging(FILE);
  const staged = rows.map((r) => stagedRow(SHOP, 'imp', r));
  assert.deepEqual(
    staged.map((r) => [r.row_number, r.status]),
    [
      [1, 'WARNING'],
      [2, 'ERROR'],
      [3, 'ERROR'],
    ]
  );
  // Raw cells keep the header as written; a surplus cell is never copied into the row.
  assert.equal(staged[0].raw_payload.Source_Order_ID, 'P-1');
  assert.equal(
    JSON.stringify(staged, (_k, v) => (typeof v === 'bigint' ? `${v}` : v)).includes('secret-x'),
    false
  );
  assert.equal(
    staged[0].raw_sha256,
    createHash('sha256').update(JSON.stringify(staged[0].raw_payload)).digest('hex')
  );
  assert.deepEqual(
    [staged[0].source_order_id, staged[0].expected_cod_vnd, staged[0].carrier_code],
    ['P-1', 450000n, 'GHN']
  );
  // A malformed COD is never rounded into a canonical value; it stays only in the raw cells.
  assert.equal(staged[1].expected_cod_vnd, null);
  assert.equal(staged[1].raw_payload.expected_cod_vnd, '1.5');
  assert.deepEqual(staged[2].issues, [{ field: 'row', code: 'EXTRA_CELLS', severity: 'ERROR' }]);
  assert.equal(staged[0].merchant_id, SHOP);
  const facts = revisionFacts(profile, 10, 'a'.repeat(64));
  assert.deepEqual(
    [facts.status, facts.row_count, facts.error_row_count, facts.expected_cod_total_vnd],
    ['BLOCKED', 3, 2, 450000]
  );
  assert.equal(facts.mapping_version, 1);
  const clean = analyseForStaging('source_order_id,expected_cod_vnd\nA,1\n');
  assert.equal(revisionFacts(clean.profile, 1, 'a'.repeat(64)).status, 'STAGED');
  assert.equal(stagedRow(SHOP, 'imp', clean.rows[0]).issues, Prisma.DbNull);
});

test('AC-IMP-03-05: a file name is required, kept as its final segment and must be .csv; U+0000 is refused', () => {
  assert.equal(stagingFileName('C:\\exports\\dec/orders.CSV'), 'orders.CSV');
  assert.equal(
    codeOf(() => stagingFileName(undefined)),
    '400:file_name:REQUIRED'
  );
  assert.equal(
    codeOf(() => stagingFileName('../')),
    '400:file_name:REQUIRED'
  );
  assert.equal(
    codeOf(() => stagingFileName('orders.xlsx')),
    '400:file_name:INVALID_FILE_TYPE'
  );
  assert.equal(
    codeOf(() => analyseForStaging('source_order_id,expected_cod_vnd\nA\u0000,1\n')),
    '400:content:INVALID_ENCODING'
  );
  // A file that is not template v1 is refused whole before anything is stored.
  assert.equal(
    codeOf(() => analyseForStaging('phone\n1\n')),
    '400:content:UNKNOWN_COLUMN'
  );
});

/** A fake transaction that records every write; `held` is the shop's revision of the same bytes. */
function harness(opts: { held?: Record<string, unknown>; last?: number; putFails?: boolean }) {
  const calls: string[] = [];
  const wheres: unknown[] = [];
  const rowBatches: number[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    productCapability: capabilities,
    $queryRaw: async () => calls.push('lock'),
    sourceOrderImport: {
      findFirst: async (q: { where: Record<string, unknown>; select?: unknown }) => {
        wheres.push(q.where);
        if (q.select) return opts.last ? { revision: opts.last } : null;
        return opts.held ?? null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.push('create');
        return { id: randomUUID(), created_at: new Date(), ...data };
      },
    },
    sourceOrderImportRow: {
      createMany: async ({ data }: { data: unknown[] }) => rowBatches.push(data.length),
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data),
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    sourceOrderImport: { findFirst: async () => null },
  };
  const rbac = { lockAndAuthorizeActor: async () => calls.push('authorize') };
  const storage = {
    objectPath: (key: string) => `s3://b/${key}`,
    putObject: async () => {
      calls.push('put');
      if (opts.putFails) throw new Error('down');
    },
    discardObject: async () => calls.push('discard'),
  };
  const config = { MALWARE_SCANNER_ENABLED: true, MAX_IMPORT_FILE_SIZE_BYTES: 1 << 20 };
  const service = new SourceOrderStagingService(
    db as never,
    rbac as never,
    storage as never,
    config as never
  );
  const stage = (text: string) =>
    service.stage(
      { merchantId: SHOP, userId: USER, role: 'OWNER' } as never,
      { bytes: Buffer.from(text), text, fileName: 'dec 0901234567.csv' },
      randomUUID()
    );
  return { stage, calls, wheres, rowBatches, audits };
}

test('AC-IMP-03-05: a new file becomes the next revision with rows in chunks and one masked audit row', async () => {
  const rows = Array.from({ length: ROW_CHUNK + 5 }, (_, i) => `P-${i},1000`);
  const text = ['source_order_id,expected_cod_vnd', ...rows].join('\n');
  const h = harness({ last: 4 });
  const result = await h.stage(text);
  assert.equal(result.created, true);
  assert.deepEqual(
    [result.data.revision, result.data.status, result.data.row_count],
    [5, 'STAGED', ROW_CHUNK + 5]
  );
  assert.equal(result.data.expected_cod_total_vnd, (ROW_CHUNK + 5) * 1000);
  assert.equal(result.data.profile.file_sha256, result.data.file_sha256);
  assert.equal('storage_path' in result.data || 'merchant_id' in result.data, false);
  assert.deepEqual(h.calls, ['lock', 'authorize', 'put', 'create']);
  assert.deepEqual(h.rowBatches, [ROW_CHUNK, 5]);
  // Every lookup is scoped to the session's shop.
  for (const where of h.wheres) assert.equal((where as { merchant_id: string }).merchant_id, SHOP);
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].action, 'source_order_import.staged');
  assert.equal(/0901234567|dec |P-1/.test(JSON.stringify(h.audits[0])), false);
});

test('AC-IMP-03-05: the same bytes replay the stored revision without any write', async () => {
  const held = {
    id: randomUUID(),
    merchant_id: SHOP,
    storage_path: 's3://b/k',
    revision: 2,
    status: 'BLOCKED',
    expected_cod_total_vnd: 7n,
    profile: { blocked: true },
    created_at: new Date(),
  };
  const h = harness({ held });
  const result = await h.stage('source_order_id,expected_cod_vnd\nA,7\n');
  assert.equal(result.created, false);
  assert.deepEqual([result.data.id, result.data.revision], [held.id, 2]);
  assert.deepEqual(h.calls, ['lock', 'authorize']);
  assert.deepEqual([h.rowBatches.length, h.audits.length], [0, 0]);
  assert.equal('storage_path' in result.data, false);
});

test('AC-IMP-03-05: a storage failure is 503, retryable, and nothing is committed', async () => {
  const h = harness({ putFails: true });
  await assert.rejects(h.stage('source_order_id,expected_cod_vnd\nA,7\n'), (error) => {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 503);
    assert.equal(error.code, 'STORAGE_UNAVAILABLE');
    return true;
  });
  assert.deepEqual(h.calls, ['lock', 'authorize', 'put', 'discard']);
  assert.equal(h.audits.length, 0);
});

test('AC-IMP-03-05: staging answers 403 before a body or file-name problem, then the file name', async () => {
  const controller = new SourceOrderImportsController({} as never, {} as never);
  const shop = randomUUID();
  const statusOf = async (role: string, csvRead: unknown, query: Record<string, unknown>) => {
    try {
      await controller.stage(
        {
          merchantId: shop,
          actorContext: { userId: randomUUID(), merchantId: shop, role },
          sourceOrderCsv: csvRead as never,
          query,
        },
        {} as never
      );
      return 'ACCEPTED';
    } catch (error) {
      assert.ok(error instanceof CanonicalApiException);
      return `${error.getStatus()}:${error.code}`;
    }
  };
  const ok = { bytes: Buffer.from('a'), text: 'a' };
  assert.equal(await statusOf('PLATFORM_ADMIN', { problem: 'not_utf8' }, {}), '403:FORBIDDEN');
  assert.equal(await statusOf('OWNER', { problem: 'too_large' }, {}), '413:PAYLOAD_TOO_LARGE');
  assert.equal(await statusOf('OWNER', ok, {}), '400:VALIDATION_ERROR');
});

test('AC-IMP-03-05: the reader reads the staging path itself, never a later sub-route', async () => {
  const readers = new Map<
    string,
    (req: IncomingMessage, res: ServerResponse, next: () => void) => void
  >();
  registerSourceOrderProfileReader(
    { use: (path: string, fn: never) => readers.set(path, fn) },
    1024
  );
  const stageReader = readers.get(SOURCE_ORDER_STAGE_PATH)!;
  const server = createServer((req, res) => {
    // Express hands a prefix-mounted middleware the rest of the path.
    req.url = req.url!.slice(SOURCE_ORDER_STAGE_PATH.length) || '/';
    stageReader(req, res, () => {
      const read = (req as { sourceOrderCsv?: { text?: string } }).sourceOrderCsv;
      res.end(JSON.stringify({ text: read?.text ?? null }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const post = async (suffix: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${SOURCE_ORDER_STAGE_PATH}${suffix}`, {
        method: 'POST',
        headers: { 'content-type': 'text/csv' },
        body: 'a,b',
      });
      return (await res.json()) as { text: string | null };
    };
    assert.equal((await post('?file_name=a.csv')).text, 'a,b');
    assert.equal((await post('')).text, 'a,b');
    assert.equal((await post('/x/promotion')).text, null);
  } finally {
    server.close();
  }
});

test('FEAT-ADM-06 a shop without BULK_IMPORT cannot stage; nothing is stored', async () => {
  capabilities.disable('BULK_IMPORT');
  try {
    const h = harness({});
    await assert.rejects(h.stage('source_order_id,expected_cod_vnd\nA,7\n'), (error) => {
      assert.ok(error instanceof CanonicalApiException);
      return error.getStatus() === 403 && error.code === 'CAPABILITY_DISABLED';
    });
    assert.deepEqual(h.calls, ['lock', 'authorize']);
    assert.equal(h.audits.length, 0);
  } finally {
    capabilities.reset();
  }
});
