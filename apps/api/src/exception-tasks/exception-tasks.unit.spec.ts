import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { Readable } from 'node:stream';
import {
  parseAssignmentBody,
  registerExceptionTaskParsers,
  rewriteAssignmentPath,
} from './exception-task-body';
import { canonicalPayload } from './exception-task.filter';
import { assignmentInput } from './exception-task-input';
import { caseWritable, decide } from './exception-task-rules';
import { ExceptionTasksService } from './exception-tasks.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const CASE = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const AGENT = '44444444-4444-4444-8444-444444444444';
const W1 = '55555555-5555-4555-8555-555555555555';
const W2 = '66666666-6666-4666-8666-666666666666';
const PERM = 'shipment:track_exceptions';

type User = { id: string; role: string; status: string; warehouse_scopes: string[] };

function fixture(opts: { caseRow?: Record<string, unknown> | null; users?: User[] } = {}) {
  const users = opts.users ?? [
    { id: OWNER, role: 'OWNER', status: 'active', warehouse_scopes: [] },
    { id: AGENT, role: 'OPS_CSKH', status: 'active', warehouse_scopes: [W1] },
  ];
  let row =
    opts.caseRow === null
      ? null
      : {
          id: CASE,
          branch_id: null,
          warehouse_id: W1,
          status: 'OPEN',
          assigned_to: null,
          version: 3,
          updated_at: new Date('2026-12-03T00:00:00Z'),
          ...opts.caseRow,
        };
  const audits: any[] = [];
  const caseWheres: any[] = [];
  const tx = {
    exceptionCase: {
      findFirst: async ({ where }: any) => {
        caseWheres.push(where);
        return row && where.id === row.id && where.merchant_id === SHOP ? { ...row } : null;
      },
      updateMany: async ({ where, data }: any) => {
        if (!row || where.version !== row.version) return { count: 0 };
        row = {
          ...row,
          status: data.status,
          assigned_to: data.assigned_to,
          version: row.version + 1,
        };
        return { count: 1 };
      },
    },
    user: {
      findFirst: async ({ where }: any) => {
        const u = users.find((x) => x.id === where.id && where.merchant_id === SHOP);
        return u && { ...u, custom_role_id: null, store_scopes: [] };
      },
    },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'W1' },
        { id: W2, code: 'W2' },
      ],
    },
    branch: { findMany: async () => [] },
    auditLog: { create: async ({ data }: any) => void audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: any) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: any) => {
      const u = users.find((x) => x.id === actor.userId)!;
      return {
        actorSnapshot: { ...actor, merchantId: SHOP, role: u.role },
        permSet: new Set([PERM]),
      };
    },
    getActorPermissions: async () => [PERM],
  };
  const service = new ExceptionTasksService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, audits, caseWheres, current: () => row };
}

const as = (userId: string) => ({ userId, merchantId: SHOP });
async function status(promise: Promise<unknown>) {
  try {
    await promise;
    return 0;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const e = (err.getResponse() as any).error;
    return `${err.getStatus()} ${e.code}${e.fields ? ` ${e.fields[0].code}` : ''}`;
  }
}

test('AC-EXC-03-01: the owner assigns an open case; it becomes ASSIGNED, version+1, audited', async () => {
  const f = fixture();
  const out = await f.service.assign(
    as(OWNER),
    CASE.toUpperCase(),
    { assignee_user_id: AGENT, version: 3 },
    'c'
  );
  assert.deepEqual(
    { ...out.data, updated_at: undefined },
    { id: CASE, status: 'ASSIGNED', assigned_to: AGENT, version: 4, updated_at: undefined }
  );
  assert.deepEqual(f.caseWheres[0], {
    id: CASE,
    merchant_id: SHOP,
    shipment: { merchant_id: SHOP },
  });
  assert.equal(f.audits.length, 1);
  assert.deepEqual(f.audits[0].new_value, { status: 'ASSIGNED', assigned_to: AGENT, version: 4 });
  assert.equal(JSON.stringify(f.audits[0]).includes('"c"'), false);
});

test('AC-EXC-03-02: self-assignment acknowledges; a retry of the same command is unchanged', async () => {
  const f = fixture();
  await f.service.assign(as(AGENT), CASE, { assignee_user_id: AGENT, version: 3 }, 'c');
  const again = await f.service.assign(
    as(AGENT),
    CASE,
    { assignee_user_id: AGENT, version: 3 },
    'c'
  );
  assert.equal(again.data.version, 4);
  assert.equal(f.audits.length, 1);
});

test('AC-EXC-03-03: stale version, finished case and ineligible assignee are refused', async () => {
  const stale = fixture({ caseRow: { status: 'ASSIGNED', assigned_to: OWNER, version: 5 } });
  assert.equal(
    await status(
      stale.service.assign(as(OWNER), CASE, { assignee_user_id: AGENT, version: 4 }, 'c')
    ),
    '409 VERSION_CONFLICT'
  );
  const closed = fixture({ caseRow: { status: 'RESCUED' } });
  assert.equal(
    await status(
      closed.service.assign(as(OWNER), CASE, { assignee_user_id: AGENT, version: 3 }, 'c')
    ),
    '409 CASE_CLOSED'
  );
  // The agent is granted W1 only, so it cannot be given a W2 case.
  const outOfScope = fixture({ caseRow: { warehouse_id: W2 } });
  assert.equal(
    await status(
      outOfScope.service.assign(as(OWNER), CASE, { assignee_user_id: AGENT, version: 3 }, 'c')
    ),
    '400 VALIDATION_ERROR ASSIGNEE_NOT_ELIGIBLE'
  );
  assert.equal(outOfScope.current()?.version, 3);
});

test('AC-EXC-03-04: another shop or an unreadable case is 404; tenant-wide reading never grants a write', async () => {
  const missing = fixture({ caseRow: null });
  assert.equal(
    await status(
      missing.service.assign(as(OWNER), CASE, { assignee_user_id: OWNER, version: 1 }, 'c')
    ),
    '404 RESOURCE_NOT_FOUND'
  );
  const other = fixture({ caseRow: { warehouse_id: W2 } });
  assert.equal(
    await status(
      other.service.assign(as(AGENT), CASE, { assignee_user_id: AGENT, version: 3 }, 'c')
    ),
    '404 RESOURCE_NOT_FOUND'
  );
  assert.equal(
    await status(
      other.service.assign(as(OWNER), 'not-a-uuid', { assignee_user_id: OWNER, version: 3 }, 'c')
    ),
    '404 RESOURCE_NOT_FOUND'
  );
  const tenantWide = {
    tenantWide: true,
    branches: { all: false, ids: [] },
    warehouses: { all: false, ids: [W1] },
  };
  assert.equal(caseWritable(tenantWide, { branch_id: null, warehouse_id: null }), false);
  assert.equal(caseWritable(tenantWide, { branch_id: null, warehouse_id: W2 }), false);
  assert.equal(caseWritable(tenantWide, { branch_id: null, warehouse_id: W1 }), true);
  const all = {
    tenantWide: true,
    branches: { all: true, ids: [] },
    warehouses: { all: true, ids: [] },
  };
  assert.equal(caseWritable(all, { branch_id: null, warehouse_id: null }), true);
});

test('AC-EXC-03-05: strict body and input validation never echo values', () => {
  assert.deepEqual(parseAssignmentBody('{"version":1,"version":2}'), { problem: 'duplicate_key' });
  assert.deepEqual(parseAssignmentBody('{"version":1.0}'), { problem: 'not_integer' });
  assert.deepEqual(parseAssignmentBody('{"version":1e0}'), { problem: 'not_integer' });
  assert.deepEqual(parseAssignmentBody('{"version":2}'), { value: { version: 2 } });
  assert.deepEqual(parseAssignmentBody('{'), { problem: 'invalid_json' });
  const fields = (body: unknown) => {
    try {
      assignmentInput(body);
      return [];
    } catch (err) {
      return ((err as CanonicalApiException).getResponse() as any).error.fields;
    }
  };
  assert.deepEqual(
    fields({ assignee_user_id: 'secret-0912345678', version: 0, merchant_id: SHOP }).map(
      (f: any) => `${f.field}:${f.code}`
    ),
    ['body:UNKNOWN_FIELD', 'assignee_user_id:INVALID', 'version:INVALID']
  );
  assert.equal(
    JSON.stringify(fields({ assignee_user_id: 'secret-0912345678', version: 1 })).includes('0912'),
    false
  );
  assert.equal(
    rewriteAssignmentPath('/api/v1/exceptions/%FF/assignment'),
    '/api/v1/exceptions/invalid/assignment'
  );
  assert.equal(
    rewriteAssignmentPath(`/api/v1/exceptions/${CASE}/assignment`),
    `/api/v1/exceptions/${CASE}/assignment`
  );
  assert.equal(
    decide(
      { status: 'CONTACTING', assigned_to: OWNER, version: 2 },
      { assignee_user_id: AGENT, version: 2 }
    ).kind,
    'apply'
  );
  assert.deepEqual(
    canonicalPayload({
      error: { code: 'X', message: 'm', retryable: false, current_version: 1.5 },
    }),
    null
  );
});

/** Runs the strict assignment reader as Express mounts it: url keeps an absolute-form origin, path does not. */
function runAssignmentReader(
  url: string,
  path: string,
  body: string,
  headers: Record<string, string> = {}
) {
  const layers: any[] = [];
  registerExceptionTaskParsers({ use: (...args: any[]) => layers.push(args.at(-1)) });
  const req: any = Readable.from([Buffer.from(body)]);
  Object.assign(req, {
    method: 'POST',
    url,
    path,
    headers: {
      'content-type': 'application/json',
      'content-length': String(body.length),
      ...headers,
    },
  });
  const res: any = { statusCode: 200, headersSent: false, setHeader() {}, end() {} };
  return new Promise<{ status: number; next: boolean; body?: unknown; sent?: any }>((resolve) => {
    res.end = (payload?: unknown) =>
      resolve({
        status: res.statusCode,
        next: false,
        ...(payload === undefined ? {} : { sent: JSON.parse(String(payload)) }),
      });
    layers[1](req, res, () => resolve({ status: res.statusCode, next: true, body: req.body }));
  });
}

test('AC-EXC-03-05: an absolute-form assignment request still gets the strict body reader', async () => {
  const absolute = `http://shop.example/${CASE}/assignment`;
  // Refused by the strict reader with its canonical 400 (the envelope is checked by the D7 tests).
  const outcome = ({ status, next }: { status: number; next: boolean }) => ({ status, next });
  assert.deepEqual(
    outcome(await runAssignmentReader(absolute, `/${CASE}/assignment`, '{"version":1.0}')),
    { status: 400, next: false }
  );
  assert.deepEqual(
    outcome(
      await runAssignmentReader(absolute, `/${CASE}/ASSIGNMENT/`, '{"version":1,"version":2}')
    ),
    { status: 400, next: false }
  );
  assert.deepEqual(await runAssignmentReader(absolute, `/${CASE}/assignment`, '{"version":1}'), {
    status: 200,
    next: true,
    body: { version: 1 },
  });
  // Other routes under /exceptions are left to the global parser.
  assert.equal(
    (await runAssignmentReader(`http://shop.example/${CASE}`, `/${CASE}`, '{"version":1.0}')).next,
    true
  );
});

test('AC-EXC-03-05: an empty compressed assignment body gets the canonical 400, not the global parser', async () => {
  const path = `/${CASE}/assignment`;
  for (const encoding of ['br', 'gzip', 'deflate']) {
    const out = await runAssignmentReader(path, path, '', { 'content-encoding': encoding });
    assert.equal(out.next, false, encoding);
    assert.equal(out.status, 400, encoding);
    assert.equal(out.sent.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(
      out.sent.error.fields.map((f: any) => `${f.field}:${f.code}`),
      ['body:NOT_JSON']
    );
    assert.equal(typeof out.sent.meta.correlation_id, 'string');
  }
  // An empty identity body still reaches the route, whose input check answers it.
  assert.equal(
    (await runAssignmentReader(path, path, '', { 'content-encoding': 'identity' })).next,
    true
  );
  assert.equal((await runAssignmentReader(path, path, '')).next, true);
});

test('AC-EXC-03-05: a declared oversize compressed assignment body is 413, not the coding 400', async () => {
  const path = `/${CASE}/assignment`;
  for (const encoding of ['gzip', 'br']) {
    const out = await runAssignmentReader(path, path, '', {
      'content-encoding': encoding,
      'content-length': '4097',
    });
    assert.equal(out.next, false, encoding);
    assert.equal(out.status, 413, encoding);
  }
});
