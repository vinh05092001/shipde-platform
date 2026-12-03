import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAccess } from '@/features/exceptions/access-check';
import { decodeMe, decodeRoles } from '@/features/exceptions/access-contract';
import { ME_BODY, rolesBody } from './exception-access-fixtures';

// FEAT-EXC-02 Slice B, review round 9 (D11): GET /me and GET /roles are decoded strictly against
// OpenAPI GetMeResponse and RolesResponse, every field; an off-contract 200 is an access error
// with retry and that request's lookup code, never a grant.
type Path = Array<string | number>;
const ROLES = rolesBody(['shipment:track_exceptions']);

function edit(body: unknown, path: Path, value: unknown, remove = false) {
  const copy = structuredClone(body) as Record<string | number, unknown>;
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  if (remove) delete at[last];
  else at[last] = value;
  return copy;
}
const without = (body: unknown, path: Path) => edit(body, path, undefined, true);
const label = (path: Path, value?: unknown) =>
  `${path.join('.')}${value === undefined ? '' : ` = ${JSON.stringify(value)}`}`;

const P = ['data'];
const NP = [...P, 'notification_preferences'];
const ROLE = ['data', 'roles', 0];
const PERM = [...ROLE, 'permissions', 0];

test('on-contract answers are accepted, minimal and full', () => {
  assert.ok(decodeMe(ME_BODY));
  assert.ok(decodeRoles(ROLES));
  const minimal = {
    data: { id: ME_BODY.data.id, full_name: '', role: 'OWNER', language: 'vi', timezone: 'UTC' },
  };
  assert.equal(decodeMe(minimal)?.role, 'OWNER');
  for (const path of [
    ...['merchant_id', 'email', 'phone', 'avatar_url', 'default_warehouse_id'].map((k) => [
      ...P,
      k,
    ]),
    [...P, 'custom_role_id'],
    [...P, 'merchant'],
    [...ROLE, 'code'],
    [...ROLE, 'description'],
    [...ROLE, 'merchant_id'],
    [...PERM, 'description'],
  ]) {
    const body = path[1] === 'roles' ? ROLES : ME_BODY;
    const decode = path[1] === 'roles' ? decodeRoles : decodeMe;
    assert.ok(decode(edit(body, path, null)), `nullable ${label(path)}`);
  }
});

test('extra keys are allowed: none of these schemas sets additionalProperties: false', () => {
  for (const path of [['x'], [...P, 'x'], [...NP, 'x'], [...NP, 'channels', 'x'], ['meta', 'x']])
    assert.ok(decodeMe(edit(ME_BODY, path, 1)), label(path));
  for (const path of [['x'], ['data', 'x'], [...ROLE, 'x'], [...PERM, 'x'], ['meta', 'x']])
    assert.ok(decodeRoles(edit(ROLES, path, 1)), label(path));
});

test('each required field missing is off-contract', () => {
  for (const key of ['id', 'full_name', 'role', 'language', 'timezone'])
    assert.equal(decodeMe(without(ME_BODY, [...P, key])), null, label([...P, key]));
  assert.equal(decodeMe(without(ME_BODY, ['data'])), null);
  assert.equal(decodeMe(without(ME_BODY, ['meta', 'correlation_id'])), null);
  for (const path of [
    ['data'],
    ['meta'],
    ['data', 'roles'],
    ['meta', 'correlation_id'],
    ...[
      'id',
      'name',
      'is_system',
      'permissions_count',
      'permissions',
      'user_count',
      'created_at',
      'updated_at',
    ].map((k) => [...ROLE, k]),
    ...['id', 'code', 'name', 'category'].map((k) => [...PERM, k]),
  ])
    assert.equal(decodeRoles(without(ROLES, path)), null, label(path));
});

test('each wrong type or format is off-contract', () => {
  const me: Array<[Path, unknown]> = [
    [P, 'x'],
    [[...P, 'id'], 'not-a-uuid'],
    [[...P, 'id'], null],
    [[...P, 'merchant_id'], 'm1'],
    [[...P, 'email'], 'not an email'],
    [[...P, 'email_usable'], 'true'],
    [[...P, 'email_usable'], null],
    [[...P, 'phone'], 84],
    [[...P, 'full_name'], null],
    [[...P, 'role'], 1],
    [[...P, 'role'], null],
    [[...P, 'status'], null],
    [[...P, 'avatar_url'], {}],
    [[...P, 'language'], null],
    [[...P, 'timezone'], 7],
    [[...P, 'default_warehouse_id'], ''],
    [[...P, 'store_scopes'], 'all'],
    [[...P, 'store_scopes'], [1]],
    [[...P, 'warehouse_scopes'], [null]],
    [[...P, 'custom_role_id'], ''],
    [[...P, 'custom_role_id'], 'r1'],
    [[...P, 'notification_preferences'], null],
    [[...NP, 'channels'], []],
    [[...NP, 'channels', 'push'], 'no'],
    [[...NP, 'digest_window_minutes'], 1.5],
    [[...NP, 'digest_window_minutes'], '15'],
    [[...NP, 'subscriptions', 'cod_overdue'], 1],
    [[...P, 'merchant'], 'Shop'],
    [[...P, 'merchant', 'id'], 'm1'],
    [[...P, 'merchant', 'name'], null],
    [[...P, 'created_at'], '2026-02-30T00:00:00Z'],
    [[...P, 'created_at'], null],
    [['meta'], null],
    [['meta', 'correlation_id'], 1],
  ];
  for (const [path, value] of me)
    assert.equal(decodeMe(edit(ME_BODY, path, value)), null, label(path, value));
  for (const body of [[], null, 'x', 1]) assert.equal(decodeMe(body), null, JSON.stringify(body));
  assert.equal(decodeMe({ data: { role: 'OWNER', custom_role_id: '' } }), null, 'round 9 repro');

  const roles: Array<[Path, unknown]> = [
    [['data'], []],
    [['data', 'roles'], {}],
    [['data', 'can_manage_roles'], 'yes'],
    [[...ROLE, 'id'], 'r1'],
    [[...ROLE, 'code'], 3],
    [[...ROLE, 'name'], null],
    [[...ROLE, 'description'], false],
    [[...ROLE, 'is_system'], 'true'],
    [[...ROLE, 'merchant_id'], 'm1'],
    [[...ROLE, 'permissions_count'], -1],
    [[...ROLE, 'permissions_count'], 1.5],
    [[...ROLE, 'permissions'], null],
    [[...ROLE, 'user_count'], '1'],
    [[...ROLE, 'created_at'], 'yesterday'],
    [[...ROLE, 'updated_at'], '2026-11-01T08:00:60Z'],
    [[...PERM, 'id'], 'p1'],
    [[...PERM, 'code'], null],
    [[...PERM, 'name'], 1],
    [[...PERM, 'description'], 0],
    [[...PERM, 'category'], null],
    [['meta'], 'x'],
    [['meta', 'correlation_id'], null],
  ];
  for (const [path, value] of roles)
    assert.equal(decodeRoles(edit(ROLES, path, value)), null, label(path, value));
  for (const body of [[], null, 'x', 1])
    assert.equal(decodeRoles(body), null, JSON.stringify(body));
});

test('an off-contract /me 200 is an access error with retry and its lookup code', async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (url: string) => {
    requests.push(String(url));
    const roles = String(url).endsWith('/roles');
    const body = roles
      ? ROLES
      : { data: { role: 'OPS_CSKH', custom_role_id: '' }, meta: { correlation_id: 'corr-me' } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const result = await loadAccess('tok-a', new AbortController().signal, () => () => {});
  assert.equal(result.answer, 'unavailable', 'never allowed');
  assert.equal(result.error?.correlationId, 'corr-me');
  assert.equal(result.error?.source, 'body');
  assert.ok(requests.every((url) => !url.includes('/exceptions')));
});
