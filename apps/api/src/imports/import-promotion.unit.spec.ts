import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csv, importsFixture } from './imports-fixture.test';

const row = (code: string, name = 'Branch', def = false) =>
  `${code},${name},active,${def},Contact,090.000.0000,Sample road,Ward,District,City`;

test('COM-04-07: revoked permission, empty and partial grants reject; an owner is unrestricted', async () => {
  const f = importsFixture();
  const { record } = await f.upload(csv(row('BR-A'), row('BR-B')));
  f.user.permissions = [];
  await assert.rejects(f.service.promoteImport(record.id, f.actor, 'corr-revoked'), {
    status: 403,
    code: 'FORBIDDEN',
  });
  Object.assign(f.user, { role: 'OPS_CSKH', permissions: ['iam:shop_config'] });
  for (const scopes of [[], ['BR-A']]) {
    f.user.store_scopes = scopes;
    await assert.rejects(f.service.promoteImport(record.id, f.actor, 'corr-scope'), {
      status: 403,
      code: 'SCOPE_UNAUTHORIZED',
    });
    assert.equal(f.branches.rows.length, 0);
    assert.equal(record.status, 'STAGED');
  }
  Object.assign(f.user, { role: 'OWNER', store_scopes: [] });
  const owned = await f.service.promoteImport(record.id, f.actor, 'corr-owner');
  assert.equal(owned.data.promoted_rows_count, 2);
  assert.equal(record.status, 'PROMOTED');
});

test('COM-04-08/09: apply normalized rows and audit once, then supersede on the next promotion', async () => {
  const f = importsFixture();
  const first = (await f.upload(csv(row('br-a'), row('BR-B')))).record;
  const result = await f.service.promoteImport(
    first.id,
    f.actor,
    '4f1c2b7e-9d3a-4c5b-8e6f-0a1b2c3d4e5f'
  );
  assert.equal(result.data.promoted_rows_count, 2);
  const [a, b] = f.branches.rows;
  assert.deepEqual([a.code, a.is_default, b.is_default], ['BR-A', true, false]);
  assert.equal(a.phone, '0900000000');
  assert.equal(first.promoted_by_user_id, f.actor.userId);
  await assert.rejects(f.service.promoteImport(first.id, f.actor, 'corr-repeat'), {
    code: 'IMPORT_ALREADY_PROMOTED',
  });
  const audit = f.audits.find((e) => e.action === 'BRANCH_CREATED' && e.entity_id === a.id)!;
  assert.equal(audit.reason, 'correlation_id:4f1c2b7e-9d3a-4c5b-8e6f-0a1b2c3d4e5f');
  assert.equal(audit.new_value.row_number, 1);
  assert.match(audit.new_value.contact_phone, /\*/);
  assert.doesNotMatch(JSON.stringify(f.audits), /0900000000|Sample road/);
  assert.equal(f.audits.filter((e) => e.action === 'IMPORT_PROMOTED').length, 1);

  const next = (await f.upload(csv(row('BR-B', 'New default', true)))).record;
  a.id = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  b.id = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  Object.assign(f.user, { role: 'OPS_CSKH', store_scopes: [b.id] });
  await assert.rejects(f.service.promoteImport(next.id, f.actor, 'corr-next'), { status: 403 });
  f.user.store_scopes.push(a.id);
  const promoted = await f.service.promoteImport(next.id, f.actor, 'corr-next');
  assert.equal(promoted.data.superseded_revisions_count, 1);
  assert.deepEqual(
    [first.status, next.status, a.is_default, b.is_default],
    ['SUPERSEDED', 'PROMOTED', false, true]
  );
});

test('COM-04-08: stale revisions and inconsistent durable row totals cannot be applied', async () => {
  const f = importsFixture();
  const first = (await f.upload(csv(row('BR-A')))).record;
  const next = (await f.upload(csv(row('BR-B')))).record;
  await assert.rejects(f.service.promoteImport(first.id, f.actor, 'corr-old'), {
    code: 'REVISION_NOT_LATEST',
  });
  next.control_totals.valid_rows++;
  await assert.rejects(f.service.promoteImport(next.id, f.actor, 'corr-invalid'), {
    code: 'IMPORT_BLOCKED',
  });
  assert.equal(f.branches.rows.length, 0);
});

test('COM-04-09: audits record the locked actor role, not the role on the request', async () => {
  const f = importsFixture();
  const { record } = await f.upload(csv(row('BR-A')));
  // An administrator changed the caller's role after authentication; the new role still grants.
  Object.assign(f.user, { role: 'MANAGER', store_scopes: ['*'] });
  await f.service.promoteImport(record.id, f.actor, 'corr-role');
  const promotion = f.audits.filter((e) =>
    ['BRANCH_CREATED', 'IMPORT_PROMOTED'].includes(e.action)
  );
  assert.equal(promotion.length, 2);
  assert.deepEqual(
    promotion.map((e) => e.actor),
    ['MANAGER', 'MANAGER']
  );
});

test('COM-04-08: a deadlock victim is retried in a fresh transaction, never a 500', async () => {
  const f = importsFixture();
  const { record } = await f.upload(csv(row('BR-A')));
  const run = f.db.$transaction;
  let aborts = 1;
  f.db.$transaction = (work: (tx: unknown) => unknown) => {
    if (aborts-- > 0)
      return Promise.reject(
        Object.assign(new Error('deadlock detected'), { code: 'P2010', meta: { code: '40P01' } })
      );
    return run(work);
  };
  const result = await f.service.promoteImport(record.id, f.actor, 'corr-deadlock');
  assert.equal(result.data.status, 'PROMOTED');
  assert.equal(f.audits.filter((e) => e.action === 'IMPORT_PROMOTED').length, 1);

  const next = (await f.upload(csv(row('BR-B')))).record;
  f.db.$transaction = () =>
    Promise.reject(Object.assign(new Error('deadlock detected'), { code: 'P2010' }));
  await assert.rejects(f.service.promoteImport(next.id, f.actor, 'corr-stuck'), {
    status: 409,
    code: 'CONFLICT',
  });
  assert.equal(next.status, 'STAGED');
});

test('FEAT-ADM-06 D5: a branch import past max_branches is 409 and applies nothing; updates are not additions', async () => {
  const f = importsFixture();
  let max_branches: number | null = 1;
  f.db.shopLimit = {
    findUnique: async () => ({
      max_active_users: null,
      max_warehouses: null,
      max_branches,
      max_carrier_accounts: null,
    }),
  };
  const first = (await f.upload(csv(row('BR-A'), row('BR-B')))).record;
  await assert.rejects(f.service.promoteImport(first.id, f.actor, 'corr-limit'), (err: any) => {
    const body = err.getResponse().error;
    assert.equal(err.getStatus(), 409);
    assert.deepEqual(
      [body.code, body.limit_key, body.limit],
      ['SHOP_LIMIT_REACHED', 'max_branches', 1]
    );
    return true;
  });
  assert.equal(f.branches.rows.length, 0);
  assert.equal(first.status, 'STAGED');
  max_branches = null;
  assert.equal((await f.service.promoteImport(first.id, f.actor, 'c')).data.promoted_rows_count, 2);
  // Lowered below usage: an import that only updates existing branches still applies.
  max_branches = 1;
  const edit = (await f.upload(csv(row('BR-B', 'Renamed')))).record;
  assert.equal((await f.service.promoteImport(edit.id, f.actor, 'c2')).data.promoted_rows_count, 1);
  assert.equal(f.branches.rows.length, 2);
});
