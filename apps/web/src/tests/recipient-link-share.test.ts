import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRecipientTrackingUrl,
  decodeIssuedRecipientLink,
  isRecipientToken,
  issueRecipientTrackingLink,
  settleIssueAnswer,
} from '@/features/recipient-tracking/recipient-link-api';
import { TrackingError } from '@/features/tracking/tracking-api';

// FEAT-RECIP-01 Slice B2: strict OpenAPI decoding, 43-char token validation, same-origin URL,
// bodyless POST with no-store/no-referrer, and cross-tab/session-generation staleness.
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const LINK_ID = '00000000-0000-4000-8000-0000000000aa';
const VALID_TOKEN = 'AbCdEfGh' + 'IjKlMnOp' + 'QrStUvWx' + 'Yz012345' + '6789_-Ab' + 'CdE';

const payload = (dataExtra: object = {}, metaExtra: object = {}) => ({
  data: {
    link_id: LINK_ID,
    shipment_id: SHIPMENT,
    token: VALID_TOKEN,
    expires_at: '2026-12-19T03:00:00Z',
    ...dataExtra,
  },
  meta: {
    correlation_id: 'corr-201',
    ...metaExtra,
  },
});

test('validates 43-character base64url tokens strictly', () => {
  assert.equal(VALID_TOKEN.length, 43);
  assert.equal(isRecipientToken(VALID_TOKEN), true);
  assert.equal(isRecipientToken('A'.repeat(42)), false);
  assert.equal(isRecipientToken('A'.repeat(44)), false);
  assert.equal(isRecipientToken(`${'A'.repeat(42)}+`), false);
  assert.equal(isRecipientToken(`${'A'.repeat(42)}/`), false);
  assert.equal(isRecipientToken(`${'A'.repeat(42)}=`), false);
  assert.equal(isRecipientToken(`${'A'.repeat(42)} `), false);
  assert.equal(isRecipientToken(null), false);
  assert.equal(isRecipientToken(123), false);
});

test('decodes a published 201 RecipientTrackingLinkResponse and rejects off-contract payloads', () => {
  const decoded = decodeIssuedRecipientLink(payload(), SHIPMENT.toUpperCase());
  assert.ok(decoded);
  assert.equal(decoded.correlationId, 'corr-201');
  assert.equal(decoded.link.link_id, LINK_ID);
  assert.equal(decoded.link.shipment_id, SHIPMENT);
  assert.equal(decoded.link.token, VALID_TOKEN);
  assert.equal(decoded.link.expires_at, '2026-12-19T03:00:00Z');

  const refused: [string, unknown][] = [
    ['extra root key', { ...payload(), extra: true }],
    ['extra data key', payload({ url: 'https://evil.example/x' })],
    ['extra meta key', payload({}, { evaluated_at: '2026-12-05T00:00:00Z' })],
    ['short token (42)', payload({ token: 'A'.repeat(42) })],
    ['long token (44)', payload({ token: 'A'.repeat(44) })],
    ['non-base64url token', payload({ token: `${'A'.repeat(42)}/` })],
    ['mismatched shipment_id', payload({ shipment_id: '00000000-0000-4000-8000-000000000099' })],
    ['non-uuid link_id', payload({ link_id: 'not-a-uuid' })],
    ['bad expires_at', payload({ expires_at: '2026-02-30T00:00:00Z' })],
    ['empty correlation_id', payload({}, { correlation_id: '' })],
    ['missing meta', { data: payload().data }],
    ['null body', null],
  ];
  for (const [name, sample] of refused) {
    assert.equal(decodeIssuedRecipientLink(sample, SHIPMENT), null, name);
  }
});

test('builds a same-origin /recipient-tracking/{token} URL only for valid tokens and http(s) origins', () => {
  assert.equal(
    buildRecipientTrackingUrl(VALID_TOKEN, 'https://app.shipde.net'),
    `https://app.shipde.net/recipient-tracking/${VALID_TOKEN}`
  );
  assert.equal(
    buildRecipientTrackingUrl(VALID_TOKEN, 'http://localhost:3000'),
    `http://localhost:3000/recipient-tracking/${VALID_TOKEN}`
  );
  assert.equal(buildRecipientTrackingUrl('too-short', 'https://app.shipde.net'), null);
  assert.equal(buildRecipientTrackingUrl(VALID_TOKEN, 'javascript:alert(1)'), null);
  assert.equal(buildRecipientTrackingUrl(VALID_TOKEN, 'null'), null);
  assert.equal(buildRecipientTrackingUrl(VALID_TOKEN, 'https://app.shipde.net/nested'), null);
});

test('issueRecipientTrackingLink sends bodyless POST with no-store, no-referrer, redirect error and maps status codes', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;

  try {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify(payload()), {
        status: 201,
        headers: {
          'Content-Type': 'application/json',
          'x-correlation-id': 'corr-header-201',
        },
      });
    }) as typeof fetch;

    const result = await issueRecipientTrackingLink(
      'staff-jwt',
      SHIPMENT,
      new AbortController().signal
    );
    assert.equal(result.link.token, VALID_TOKEN);
    assert.match(capturedUrl, new RegExp(`/api/v1/shipments/${SHIPMENT}/recipient-links$`));
    assert.equal(capturedInit?.method, 'POST');
    assert.equal(capturedInit?.body, undefined);
    assert.equal(capturedInit?.cache, 'no-store');
    assert.equal(capturedInit?.referrerPolicy, 'no-referrer');
    assert.equal(capturedInit?.redirect, 'error');
    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer staff-jwt');
    assert.equal(headers['Content-Type'], undefined);

    for (const [status, expectedKind] of [
      [401, 'session'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [400, 'unavailable'],
      [500, 'unavailable'],
      [503, 'unavailable'],
      [200, 'unavailable'],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response('{"error":{"message":"LEAKED_TOKEN_OR_SECRET"}}', {
          status,
          headers: { 'x-correlation-id': `corr-${status}` },
        })) as typeof fetch;
      await assert.rejects(
        () => issueRecipientTrackingLink('staff-jwt', SHIPMENT, new AbortController().signal),
        (err: unknown) => {
          assert.ok(err instanceof TrackingError, `status ${status}`);
          assert.equal(err.kind, expectedKind, `status ${status}`);
          assert.equal(err.correlationId, `corr-${status}`, `status ${status}`);
          assert.ok(!err.message.includes('LEAKED_TOKEN_OR_SECRET'));
          return true;
        }
      );
    }

    // Off-contract 201 with an invalid token never echoes the raw token in the thrown error.
    const badToken = 'BAD_RAW_TOKEN_VALUE_MUST_NOT_BE_LOGGED_12345';
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload({ token: badToken })), {
        status: 201,
        headers: { 'x-correlation-id': 'corr-bad-token' },
      })) as typeof fetch;
    await assert.rejects(
      () => issueRecipientTrackingLink('staff-jwt', SHIPMENT, new AbortController().signal),
      (err: unknown) => {
        assert.ok(err instanceof TrackingError);
        assert.equal(err.kind, 'unavailable');
        assert.equal(err.correlationId, 'corr-bad-token');
        assert.ok(!err.message.includes(badToken));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('settleIssueAnswer drops stale cross-tab answers without leaking tokens or lookup codes', () => {
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    window: globalThis,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });

  const issued = decodeIssuedRecipientLink(payload(), SHIPMENT);
  assert.ok(issued);
  const session = { token: 'token-a', generation: 1 };
  const never = () => assert.fail('stale 401 must not sign out newer session');

  // Another tab replaced the stored session while POST was in flight.
  storage.set('shipde_session_ref', 'token-b');
  for (const answer of [
    { issued },
    { caught: new TrackingError('session', 'corr-401') },
    { caught: new TrackingError('forbidden', 'corr-403') },
    { caught: new TrackingError('not_found', 'corr-404') },
    { caught: new TrackingError('unavailable', 'corr-503') },
  ]) {
    const settled = settleIssueAnswer(answer, session, never);
    assert.equal(settled.kind, 'error');
    if (settled.kind === 'error') {
      assert.equal(settled.error.kind, 'session_changed');
      assert.equal(settled.error.correlationId, null);
    }
  }

  // Same stored token, but onSessionInvalid rejects an older generation 401.
  storage.set('shipde_session_ref', 'token-a');
  const refused = settleIssueAnswer(
    { caught: new TrackingError('session', 'corr-old-401') },
    session,
    () => false
  );
  assert.equal(refused.kind, 'error');
  if (refused.kind === 'error') {
    assert.equal(refused.error.kind, 'session_changed');
    assert.equal(refused.error.correlationId, null);
  }

  // Active session accepts 201 and delegates 401.
  const okSettled = settleIssueAnswer({ issued }, session, never);
  assert.equal(okSettled.kind, 'issued');
  let reported: string | null = null;
  const sessionSettled = settleIssueAnswer(
    { caught: new TrackingError('session', 'corr-401') },
    session,
    (id) => ((reported = id), true)
  );
  assert.equal(sessionSettled.kind, 'error');
  assert.equal(reported, 'corr-401');
});
