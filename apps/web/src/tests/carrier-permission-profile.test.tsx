import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PermissionProfileControl,
  decodeSaved,
  failureOf,
  listLine,
  locks,
  refetches,
  setPermissionProfile,
  verificationNote,
  type ProfileFailure,
  type ProfileOutcome,
} from '@/features/carriers/permission-profile';

// FEAT-CAR-03 Slice B (AC-CAR-03-05): outcome rules and static states of the profile control.
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const meta = { correlation_id: 'corr-car03-b' };
const ok = (data: object) => ({ data, meta });
const err = (code: string) => ({ error: { code, message: 'server text' }, meta });
const failure = (f: ProfileFailure): ProfileOutcome => ({
  kind: 'failure',
  failure: f,
  correlationId: null,
});

test('D-B4: status line decides the failure; 403 tells fresh MFA from forbidden', () => {
  assert.equal(failureOf(401, err('SESSION_INVALID')), 'expired');
  assert.equal(failureOf(403, err('FORBIDDEN')), 'forbidden');
  assert.equal(failureOf(403, err('MFA_FRESH_AUTH_REQUIRED')), 'mfa_required');
  assert.equal(failureOf(403, null), 'forbidden');
  assert.equal(failureOf(400, err('VALIDATION_ERROR')), 'invalid');
  assert.equal(failureOf(413, null), 'invalid');
  assert.equal(failureOf(404, err('CARRIER_ACCOUNT_NOT_FOUND')), 'not_found');
  for (const status of [409, 429, 500, 502, 503]) assert.equal(failureOf(status, null), 'unknown');
});

test('D-B2: a 200 counts only for this account and the requested profile', () => {
  const body = ok({ id: ID.toUpperCase(), permission_profile: 'ACTION' });
  assert.deepEqual(decodeSaved(body, ID, 'ACTION'), {
    kind: 'saved',
    profile: 'ACTION',
    correlationId: 'corr-car03-b',
  });
  assert.equal(decodeSaved(body, ID, 'OBSERVE'), null);
  assert.equal(decodeSaved(ok({ id: 'other', permission_profile: 'ACTION' }), ID, 'ACTION'), null);
  assert.equal(
    decodeSaved(ok({ id: ID, permission_profile: 'ACTION', extra: 1 }), ID, 'ACTION'),
    null
  );
  assert.equal(decodeSaved({ data: { id: ID, permission_profile: 'ACTION' } }, ID, 'ACTION'), null);
});

test('setPermissionProfile sends one PUT and never throws', async () => {
  const real = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  let reply: () => Promise<Response> = async () =>
    Response.json(ok({ id: ID, permission_profile: 'ACTION' }));
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return reply();
  }) as typeof fetch;
  try {
    assert.equal((await setPermissionProfile('tok', ID, 'ACTION')).kind, 'saved');
    assert.match(calls[0].url, new RegExp(`/api/v1/carrier-accounts/${ID}/permission-profile$`));
    assert.equal(calls[0].init.method, 'PUT');
    assert.equal(calls[0].init.body, '{"permission_profile":"ACTION"}');
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer tok');

    reply = async () => Response.json(ok({ id: ID, permission_profile: 'OBSERVE' }));
    assert.deepEqual(await setPermissionProfile('tok', ID, 'ACTION'), {
      kind: 'failure',
      failure: 'unknown',
      correlationId: 'corr-car03-b',
    });
    reply = async () => Response.json(err('MFA_FRESH_AUTH_REQUIRED'), { status: 403 });
    const mfa = await setPermissionProfile('tok', ID, 'OBSERVE');
    assert.equal(mfa.kind === 'failure' && mfa.failure, 'mfa_required');
    reply = async () => new Response('<html>bad gateway</html>', { status: 502 });
    const gateway = await setPermissionProfile('tok', ID, 'ACTION');
    assert.equal(gateway.kind === 'failure' && gateway.failure, 'unknown');
    reply = async () => {
      throw new TypeError('network');
    };
    assert.deepEqual(await setPermissionProfile(null, ID, 'ACTION'), failure('unknown'));
    assert.equal((calls[4].init.headers as Record<string, string>).Authorization, undefined);
  } finally {
    globalThis.fetch = real;
  }
});

test('D-B2/D-B4: which outcomes re-read the list and which lock the control', () => {
  const saved: ProfileOutcome = { kind: 'saved', profile: 'ACTION', correlationId: 'c' };
  assert.ok(refetches(saved));
  assert.ok(refetches(failure('unknown')));
  assert.ok(refetches(failure('not_found')));
  for (const f of ['invalid', 'expired', 'forbidden', 'mfa_required'] as const)
    assert.ok(!refetches(failure(f)), f);
  for (const f of ['expired', 'forbidden', 'mfa_required'] as const)
    assert.ok(locks(failure(f)), f);
  for (const f of ['invalid', 'unknown', 'not_found'] as const) assert.ok(!locks(failure(f)), f);
  assert.ok(!locks(saved));
  assert.match(listLine(failure('unknown'), false) ?? '', /Tải lại/);
  assert.match(listLine(saved, true) ?? '', /quyền đang lưu/);
  assert.equal(listLine(failure('invalid'), true), null);
});

test('D-B3: verification is described separately from the permission choice', () => {
  assert.match(verificationNote('OBSERVE', 'ACTIVE'), /^Chỉ theo dõi/);
  assert.match(verificationNote('ACTION', 'TESTING'), /chưa được xác minh/);
  assert.match(verificationNote('ACTION', 'INVALID'), /chưa được xác minh/);
  assert.match(verificationNote('ACTION', 'ACTIVE'), /năng lực được hãng xác minh/);
});

test('the row control offers the opposite profile and shows the verification note', () => {
  const render = (permission_profile: 'OBSERVE' | 'ACTION', status: string) =>
    renderToStaticMarkup(
      <PermissionProfileControl
        account={{ id: ID, carrier_code: 'GHN', alias: 'Kho A', permission_profile, status }}
        token="tok"
        onSignIn={() => {}}
        onRefetch={async () => true}
      />
    );
  const observe = render('OBSERVE', 'TESTING');
  assert.match(observe, />Cho phép thao tác</);
  assert.match(observe, /aria-label="Cho phép thao tác — GHN Kho A"/);
  assert.match(observe, /aria-disabled="false"/);
  assert.doesNotMatch(observe, /Xác nhận cho phép thao tác/);
  const partial = render('ACTION', 'TESTING');
  assert.match(partial, />Chuyển về chỉ theo dõi</);
  assert.match(partial, /kết nối chưa được xác minh/);
});
