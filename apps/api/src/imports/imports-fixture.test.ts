import { setImmediate } from 'node:timers/promises';
import type { AppConfig } from '@shipde/config';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { ImportsService } from './imports.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
export const capabilities = capabilityStore();

type Rec = Record<string, any>;

type Relations = Record<string, (rec: Rec, where: Rec) => boolean>;

// Matches the Prisma `where` shapes the imports module uses: equality, `in`, `lt`, `OR`
// and relation filters supplied by the table.
function matches(rec: Rec, where: Rec = {}, rel: Relations = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return value.some((w: Rec) => matches(rec, w, rel));
    if (rel[key]) return rel[key](rec, value);
    if (value instanceof Date) return rec[key]?.getTime() === value.getTime();
    if (value && typeof value === 'object' && 'in' in value) return value.in.includes(rec[key]);
    if (value && typeof value === 'object' && 'not' in value) return rec[key] !== value.not;
    if (value && typeof value === 'object' && 'lt' in value) return rec[key] < value.lt;
    if (value && typeof value === 'object' && 'gt' in value) return rec[key] > value.gt;
    return rec[key] === value;
  });
}

// Every `where` the code sends, so tests can check tenant predicates.
export const calls: { model: string; op: string; where: Rec; args: Rec }[] = [];

function table(prefix: string, rows: Rec[] = [], rel: Relations = {}) {
  const all = (where?: Rec) => rows.filter((r) => matches(r, where, rel));
  const log =
    <A extends Rec>(op: string, fn: (args: A) => unknown) =>
    (args: A) => {
      calls.push({ model: prefix, op, where: args?.where ?? {}, args: args ?? {} });
      return fn(args);
    };
  const api = {
    rows,
    findFirst: ({ where, orderBy }: Rec) =>
      (orderBy ? all(where).sort((a, b) => b.revision - a.revision) : all(where))[0] ?? null,
    findMany: ({ where, orderBy, take, skip = 0 }: Rec = {}) => {
      const list = all(where);
      if (orderBy?.row_number) list.sort((a, b) => a.row_number - b.row_number);
      if (orderBy?.revision) list.sort((a, b) => b.revision - a.revision);
      if (Array.isArray(orderBy) && orderBy[0]?.created_at === 'desc')
        list.sort(
          (a, b) => b.created_at.getTime() - a.created_at.getTime() || b.revision - a.revision
        );
      return list.slice(skip, take ? skip + take : undefined);
    },
    count: ({ where }: Rec = {}) => all(where).length,
    create: ({ data }: Rec) => {
      const now = new Date();
      const rec = { id: `${prefix}-${rows.length + 1}`, created_at: now, updated_at: now, ...data };
      rows.push(rec);
      return rec;
    },
    createMany: ({ data }: Rec) => {
      for (const d of data)
        rows.push({ id: `${prefix}-${rows.length + 1}`, created_at: new Date(), ...d });
      return { count: data.length };
    },
    update: ({ where, data }: Rec) =>
      Object.assign(all(where)[0], data, { updated_at: new Date() }),
    updateMany: ({ where, data }: Rec) => {
      const hit = all(where);
      for (const r of hit) Object.assign(r, { updated_at: new Date() }, data);
      return { count: hit.length };
    },
    deleteMany: ({ where }: Rec) => {
      const keep = rows.filter((r) => !matches(r, where, rel));
      rows.splice(0, rows.length, ...keep);
    },
  };
  for (const op of [
    'findFirst',
    'findMany',
    'count',
    'update',
    'updateMany',
    'deleteMany',
  ] as const)
    (api as Rec)[op] = log(op, (api as Rec)[op]);
  return api;
}

export const BRANCH_HEADER =
  'code,name,status,is_default,contact_name,contact_phone,address_line,ward,district,city';

export function csv(...lines: string[]) {
  return Buffer.from([BRANCH_HEADER, ...lines].join('\n'), 'utf8');
}

export function importsFixture(overrides: Partial<AppConfig> = {}) {
  const merchantId = 'tenant-a';
  const imports = table('imp');
  const importRows = table('row', [], {
    import: (rec, where) => matches(imports.rows.find((i) => i.id === rec.import_id) ?? {}, where),
  });
  calls.length = 0;
  const branches = table('branch');
  const user = {
    id: 'user-1',
    merchant_id: merchantId,
    role: 'OWNER',
    store_scopes: ['*'],
    permissions: ['iam:shop_config'],
  };
  const audits: Rec[] = [];
  const replayKeys = new Map<string, string>();
  const objects = new Map<string, Buffer>();
  const db: Rec = {
    shopLimit: { findUnique: async () => null },
    productCapability: capabilities,
    $transaction: (run: (tx: unknown) => unknown) => run(db),
    $queryRaw: (sql: TemplateStringsArray, tenant: string, key?: string) => {
      if (sql[0].includes('SELECT role, store_scopes FROM users'))
        return tenant === user.merchant_id && key === user.id ? [user] : [];
      return key && replayKeys.has(JSON.stringify([tenant, key]))
        ? [{ import_id: replayKeys.get(JSON.stringify([tenant, key])) }]
        : [];
    },
    $executeRaw: (_sql: TemplateStringsArray, tenant: string, key: string, id: string) =>
      replayKeys.set(JSON.stringify([tenant, key]), id),
    branch: branches,
    import: imports,
    importRow: importRows,
    auditLog: { create: ({ data }: Rec) => audits.push(data) },
  };
  const storage = {
    objectPath: (key: string) => `mem://${key}`,
    putObject: async (key: string, body: Buffer) => {
      objects.set(`mem://${key}`, body);
      return `mem://${key}`;
    },
    getObject: async (path: string) => objects.get(path)!,
    discardObject: async (path: string) => objects.delete(path),
  };
  const config = {
    MAX_IMPORT_FILE_SIZE_BYTES: 4096,
    ALLOWED_IMPORT_MIME_TYPES: ['text/csv'],
    MALWARE_SCANNER_ENABLED: true,
    ...overrides,
  } as AppConfig;
  // Stands in for the locked in-transaction permission read.
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, current: ActorContext) => ({
      actorSnapshot: { ...current, role: user.role },
      permSet: new Set(user.permissions),
    }),
  } as unknown as RbacService;
  const service = new ImportsService(
    db as unknown as PrismaService,
    storage as unknown as StorageService,
    config,
    rbac
  );
  const actor = { userId: 'user-1', merchantId, role: 'OWNER' } as unknown as ActorContext;

  // Uploads, then lets the background validation job finish before returning.
  async function upload(
    bytes: Buffer,
    opts: { key?: string; name?: string; mime?: string; template?: string } = {}
  ) {
    const template = opts.template ?? 'branches';
    const result = await service.uploadAndProcess(
      merchantId,
      actor,
      { template_type: template },
      bytes,
      opts.name ?? `${template}.csv`,
      opts.mime ?? 'text/csv',
      opts.key,
      'corr-1'
    );
    await setImmediate();
    return { ...result, record: imports.rows.find((r) => r.id === result.data.import.id)! };
  }

  return {
    db,
    branches,
    user,
    merchantId,
    service,
    upload,
    imports,
    importRows,
    audits,
    objects,
    storage,
    actor,
  };
}
