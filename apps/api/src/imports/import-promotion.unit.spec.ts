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
