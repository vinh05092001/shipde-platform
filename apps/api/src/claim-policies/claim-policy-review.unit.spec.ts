import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import {
  CLAIM_POLICY_REVIEW_BODY_LIMIT,
  parseClaimPolicyReviewBody,
  registerClaimPolicyReviewBodyParser,
} from './claim-policy-body-parser';
import { effectiveRangesOverlap, emptyReviewInput, rejectInput } from './claim-policy-review-input';
import { ClaimPoliciesExceptionFilter } from './claim-policies.filter';

function fieldOf(fn: () => void): { field?: string; code?: string } {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return { field: err.fields?.[0]?.field, code: err.fields?.[0]?.code };
  }
  return {};
}

test('AC-CLP-01-08 validates reject reason (NFC, untrimmed, 1-500 code points, no controls) and closed schemas', () => {
  const nfd = '  Ly\u0301 do tu\u031b\u0300 cho\u0302\u0301i  ';
  const parsed = rejectInput({ reason: nfd });
  assert.equal(parsed.reason, nfd.normalize('NFC'));
  assert.ok(parsed.reason.startsWith('  ') && parsed.reason.endsWith('  '));

  // 500 NFD accented characters normalize to 500 NFC code points; 500 emoji = 500 code points.
  assert.equal([...rejectInput({ reason: 'e\u0301'.repeat(500) }).reason].length, 500);
  assert.equal([...rejectInput({ reason: '😀'.repeat(500) }).reason].length, 500);

  const invalidReasons: unknown[] = [
    '',
    '   ',
    '\t  ',
    'a'.repeat(501),
    '😀'.repeat(501),
    'SECRET-MARKER\nline2',
    'SECRET-MARKER\u0000',
    'SECRET-MARKER\u007f',
    'SECRET-MARKER\u0085',
    123,
    null,
    ['SECRET-MARKER'],
    { text: 'SECRET-MARKER' },
  ];
  for (const reason of invalidReasons) {
    assert.equal(fieldOf(() => rejectInput({ reason })).field, 'reason');
  }
  assert.equal(fieldOf(() => rejectInput({})).field, 'reason');
  assert.equal(fieldOf(() => rejectInput(Object.create({ reason: 'inherited' }))).field, 'reason');
  assert.equal(fieldOf(() => rejectInput([])).field, 'body');
  assert.equal(fieldOf(() => rejectInput(null)).field, 'body');

  for (const key of ['merchant_id', 'status', 'reviewed_by', '']) {
    const out = fieldOf(() => rejectInput({ reason: 'Hop le', [key]: 'SECRET-MARKER' }));
    assert.equal(out.field, key);
    assert.equal(out.code, 'UNKNOWN_FIELD');
  }

  emptyReviewInput(undefined);
  emptyReviewInput({});
  for (const key of ['merchant_id', 'status', 'reviewed_by', 'reason', '']) {
    const out = fieldOf(() => emptyReviewInput({ [key]: 'SECRET-MARKER' }));
    assert.equal(out.field, key);
    assert.equal(out.code, 'UNKNOWN_FIELD');
  }
  assert.equal(fieldOf(() => emptyReviewInput([])).field, 'body');
  assert.equal(fieldOf(() => emptyReviewInput(null)).field, 'body');
});

test('AC-CLP-01-11 effectiveRangesOverlap handles closed, boundary-touching, adjacent and open-ended ranges', () => {
  const r = (from: string, to: string | null) => ({ effective_from: from, effective_to: to });
  assert.equal(
    effectiveRangesOverlap(r('2026-01-01', '2026-06-30'), r('2026-07-01', '2026-12-31')),
    false
  );
  assert.equal(
    effectiveRangesOverlap(r('2026-01-01', '2026-06-30'), r('2026-06-30', '2026-12-31')),
    true
  );
  assert.equal(
    effectiveRangesOverlap(r('2026-01-01', '2026-12-31'), r('2026-03-01', '2026-04-01')),
    true
  );
  assert.equal(effectiveRangesOverlap(r('2026-01-01', '2026-05-31'), r('2026-06-01', null)), false);
  assert.equal(effectiveRangesOverlap(r('2026-01-01', '2026-06-01'), r('2026-06-01', null)), true);
  assert.equal(effectiveRangesOverlap(r('2026-01-01', null), r('2026-06-01', '2026-12-31')), true);
  assert.equal(effectiveRangesOverlap(r('2026-01-01', null), r('2027-01-01', null)), true);
  assert.equal(
    effectiveRangesOverlap(
      { effective_from: new Date('2026-01-01T00:00:00Z'), effective_to: null },
      { effective_from: new Date('2026-06-01T00:00:00Z'), effective_to: null }
    ),
    true
  );
});

test('AC-CLP-01-08 review body parser accepts empty or <= 4 KB JSON and rejects malformed or > 4 KB canonically', () => {
  assert.deepEqual(parseClaimPolicyReviewBody(undefined, Buffer.alloc(0)), {});
  assert.deepEqual(parseClaimPolicyReviewBody('application/json', Buffer.alloc(0)), {});
  assert.deepEqual(
    parseClaimPolicyReviewBody('application/json; charset=utf-8', Buffer.from('{"reason":"ok"}')),
    { reason: 'ok' }
  );
  assert.throws(() => parseClaimPolicyReviewBody('text/plain', Buffer.alloc(0)));
  assert.throws(() => parseClaimPolicyReviewBody('text/plain', Buffer.from('{}')));
  assert.throws(() => parseClaimPolicyReviewBody('application/json', Buffer.from('{bad')));

  let middleware!: (req: any, res: any, next: () => void) => void;
  registerClaimPolicyReviewBodyParser({ use: (fn: any) => (middleware = fn) });

  const sendRaw = (payload: Buffer, contentType = 'application/json') => {
    const req = Object.assign(new EventEmitter(), {
      method: 'POST',
      path: `/api/v1/policies/claims/${randomUUID()}/reject`,
      headers: { 'content-type': contentType },
      resume: () => undefined,
    });
    let status = 0;
    let headers: Record<string, string> = {};
    let body = '';
    const res = {
      writeHead(s: number, h: Record<string, string>) {
        status = s;
        headers = h;
      },
      end(chunk: string) {
        body = chunk;
      },
    };
    middleware(req, res, () => undefined);
    req.emit('data', payload);
    req.emit('end');
    return { status, headers, body: JSON.parse(body) as Record<string, any> };
  };

  const malformed = sendRaw(Buffer.from('{"reason": SECRET-MARKER'));
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
  assert.equal(typeof malformed.body.meta.correlation_id, 'string');
  assert.equal(malformed.headers['Cache-Control'], 'private, no-store');
  assert.doesNotMatch(JSON.stringify(malformed.body), /SECRET-MARKER/);

  const oversized = sendRaw(Buffer.alloc(CLAIM_POLICY_REVIEW_BODY_LIMIT + 1, 0x61));
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(typeof oversized.body.meta.correlation_id, 'string');
  assert.equal(oversized.headers['Cache-Control'], 'private, no-store');
});

test('AC-CLP-01-09..12 filter preserves review codes, adds LOGIN on SESSION_INVALID, logs class only and withholds non-UUID correlation', () => {
  const run = (exception: unknown, correlationId: string) => {
    const sent: { status?: number; headers: Record<string, string>; body?: Record<string, any> } = {
      headers: {},
    };
    const res = {
      setHeader(name: string, value: string) {
        sent.headers[name] = value;
        return res;
      },
      status(code: number) {
        sent.status = code;
        return res;
      },
      json(body: Record<string, any>) {
        sent.body = body;
        return res;
      },
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ correlationId }),
        getResponse: () => res,
      }),
    } as unknown as ArgumentsHost;
    new ClaimPoliciesExceptionFilter().catch(exception, host);
    return sent;
  };

  const filter = [
    [403, 'SELF_REVIEW_FORBIDDEN'],
    [409, 'INVALID_STATE_TRANSITION'],
    [409, 'EFFECTIVE_RANGE_OVERLAP'],
  ] as const;
  for (const [status, code] of filter) {
    const out = run(new CanonicalApiException(status, code, 'msg', false), randomUUID());
    assert.equal(out.status, status);
    assert.equal(out.body?.error.code, code);
    assert.equal(out.body?.error.retryable, false);
    assert.equal(out.headers['Cache-Control'], 'private, no-store');
  }

  const expired = run(new CanonicalApiException(401, 'SESSION_INVALID', 'expired'), randomUUID());
  assert.equal(expired.status, 401);
  assert.equal(expired.body?.error.next_action, 'LOGIN');

  const logs: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(' '));
  try {
    const nonUuid = run(new TypeError('db password SECRET-MARKER'), '0901234567-phone-corr');
    assert.equal(nonUuid.status, 500);
    assert.equal(logs.length, 1);
    const entry1 = JSON.parse(logs[0]) as Record<string, any>;
    assert.equal(entry1.level, 'error');
    assert.equal(entry1.service, 'api');
    assert.equal(entry1.metadata.error, 'TypeError');
    assert.match(entry1.correlationId, /^withheld:[\da-f-]{36}$/i);
    assert.doesNotMatch(logs[0], /SECRET-MARKER|0901234567/);

    const uuid = randomUUID();
    run(new RangeError('internal detail SECRET-MARKER'), uuid);
    assert.equal(logs.length, 2);
    const entry2 = JSON.parse(logs[1]) as Record<string, any>;
    assert.equal(entry2.correlationId, uuid);
    assert.equal(entry2.metadata.error, 'RangeError');
    assert.doesNotMatch(logs[1], /SECRET-MARKER/);
  } finally {
    console.error = origError;
  }
});
