import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ImportsService } from './imports.service';
import { capabilityStore } from '../auth/capability-store.fixture';

test('COM-04-05/06: a second key replays the staged rows and leaves the original as the only revision', async () => {
  const content = Buffer.from('code,name,address_line,district,city\nBR-1,Branch,123 Road,D1,City');
  const original = {
    id: 'original',
    merchant_id: 'tenant',
    template_type: 'branches',
    status: 'STAGED',
    revision: 1,
    idempotency_key: 'first',
    file_hash: createHash('sha256').update(content).digest('hex'),
    total_rows: 1,
    valid_rows: 0,
    warning_rows: 1,
    error_rows: 0,
    created_at: new Date(),
    updated_at: new Date(),
  };
  const imports = [original];
  const row = {
    id: 'row',
    import_id: original.id,
    row_number: 2,
    scope_identifier: 'BR-1',
    normalized_data: { name: 'Branch' },
    status: 'WARNING',
    created_at: new Date(),
  };
  const keys = new Map<string, string>();
  const db = {
    productCapability: capabilityStore(),
    $transaction: (run: Function) => run(db),
    $queryRaw: (_sql: TemplateStringsArray, _tenant: string, key?: string) =>
      key && keys.has(key) ? [{ import_id: keys.get(key) }] : [],
    $executeRaw: (_sql: TemplateStringsArray, _tenant: string, key: string, id: string) =>
      keys.set(key, id),
    import: {
      findFirst: ({ where, orderBy }: any) => {
        if (orderBy) return imports.at(-1);
        return imports.find((record) =>
          Object.entries(where).every(([key, value]: any) =>
            typeof value === 'object'
              ? record[key as keyof typeof record] !== value.not
              : record[key as keyof typeof record] === value
          )
        );
      },
      findMany: () => imports,
      create: ({ data }: any) =>
        imports.push({ ...data, id: 'duplicate', created_at: new Date(), updated_at: new Date() }),
      updateMany: ({ data }: any) => (Object.assign(original, data), { count: 1 }),
    },
    importRow: { findMany: ({ where }: any) => (where.import_id === row.import_id ? [row] : []) },
    auditLog: { create: () => ({}) },
  };
  const service = new ImportsService(
    db as any,
    {} as any,
    { ALLOWED_IMPORT_MIME_TYPES: ['text/csv'], MALWARE_SCANNER_ENABLED: true } as any,
    {} as any
  );
  const actor = { userId: 'user', merchantId: 'tenant', role: 'OWNER' } as const;
  const upload = (key: string, bytes = content) =>
    service.uploadAndProcess(
      'tenant',
      actor as any,
      { template_type: 'branches' },
      bytes,
      'branches.csv',
      'text/csv',
      key
    );
  for (const key of ['second', 'second', 'first']) {
    const result = await upload(key);
    assert.equal(result.statusCode, 200);
    assert.equal(result.data.import.id, original.id);
    assert.equal(result.data.import.revision, 1);
    assert.equal(result.data.revisions.length, 1);
    assert.equal(imports.length, 1);
    assert.deepEqual(
      result.data.preview_rows.map((r: any) => [r.import_id, r.id, r.status]),
      [[original.id, row.id, row.status]]
    );
    assert.equal(result.data.import.warning_rows, result.data.preview_rows.length);
    await assert.rejects(upload(key, Buffer.from('different')), {
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    });
  }
  assert.deepEqual(
    imports.map((r) => [r.id, r.revision, r.status]),
    [[original.id, 1, 'STAGED']]
  );
});
