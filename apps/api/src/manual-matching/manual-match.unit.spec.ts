import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { OrderScopes } from '../orders/order-scope';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { matchRoute } from './manual-match-http';
import { linkInput, pathId, unlinkInput } from './manual-match-input';
import { assertMatchable, linkDecision, shipmentWritable } from './manual-match-rules';
import { ManualMatchService, type MatchActor } from './manual-match.service';

const SHIPMENT = '11111111-2222-4333-8444-555555555555';
const SECRET = 'Gọi 0901234567 xác nhận';

function rejects(run: () => unknown, status: number, code: string) {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return err;
  }
  assert.fail(`expected ${status} ${code}`);
}

test('AC-MAT-03-03 link and unlink bodies are strict and never echo submitted values', () => {
  assert.deepEqual(
    linkInput({ shipment_id: SHIPMENT.toUpperCase(), reason: '  Mã vận đơn gõ sai  ' }),
    {
      shipment_id: SHIPMENT,
      reason: 'Mã vận đơn gõ sai',
    }
  );
  assert.equal(unlinkInput({ reason: 'Khớp nhầm\ndòng' }).reason, 'Khớp nhầm\ndòng');
  // D5: CR and CRLF line breaks and tab are allowed.
  assert.equal(unlinkInput({ reason: 'Khớp nhầm\r\ndòng' }).reason, 'Khớp nhầm\r\ndòng');
  assert.equal(unlinkInput({ reason: 'Khớp\rnhầm\tdòng' }).reason, 'Khớp\rnhầm\tdòng');
  // NFC: a decomposed "ế" is stored composed.
  assert.equal(unlinkInput({ reason: 'hết hạn' }).reason, 'hết hạn');
  const cases: Array<[unknown, string, string]> = [
    [{ shipment_id: SHIPMENT }, 'reason', 'REQUIRED'],
    [{ shipment_id: SHIPMENT, reason: '  ab  ' }, 'reason', 'INVALID_LENGTH'],
    [{ shipment_id: SHIPMENT, reason: 'x'.repeat(501) }, 'reason', 'INVALID_LENGTH'],
    [{ shipment_id: SHIPMENT, reason: `ok\u0000${SECRET}` }, 'reason', 'INVALID_CONTENT'],
    // Every other \p{Cc} control is refused: C0, DEL and C1 (U+0080–U+009F, NEL U+0085 included).
    ...['\u0007', '\u000b', '\u007f', '\u0080', '\u0085', '\u0090', '\u009b', '\u009f'].map(
      (c): [unknown, string, string] => [
        { shipment_id: SHIPMENT, reason: `ok${c}${SECRET}` },
        'reason',
        'INVALID_CONTENT',
      ]
    ),
    [{ shipment_id: SHIPMENT, reason: `ok \uD800${SECRET}` }, 'reason', 'INVALID_CONTENT'],
    [{ shipment_id: SECRET, reason: SECRET }, 'shipment_id', 'INVALID_FORMAT'],
    [{ shipment_id: SHIPMENT, reason: SECRET, merchant_id: SHIPMENT }, 'body', 'UNKNOWN_FIELD'],
    [[SECRET], 'body', 'INVALID_TYPE'],
  ];
  for (const [body, field, code] of cases) {
    const err = rejects(() => linkInput(body), 400, 'VALIDATION_ERROR');
    const fields = (err.getResponse() as { error: { fields: Array<Record<string, string>> } }).error
      .fields;
    assert.ok(
      fields.some((f) => f.field === field && f.code === code),
      `${field} ${code}`
    );
    assert.ok(!JSON.stringify(err.getResponse()).includes('0901234567'), 'value not echoed');
  }
  // 500 code points pass even when they are astral (counted as code points, not UTF-16 units).
  assert.equal([...unlinkInput({ reason: '😀'.repeat(500) }).reason].length, 500);
  rejects(() => unlinkInput({ reason: SECRET, shipment_id: SHIPMENT }), 400, 'VALIDATION_ERROR');
});

test('AC-MAT-03-03 an undecodable or non-UUID path id becomes the canonical 404', () => {
  assert.equal(
    matchRoute('/api/v1/carrier-statement-lines/%FF/matches'),
    '/api/v1/carrier-statement-lines/invalid/matches'
  );
  assert.equal(
    matchRoute('/API/v1/carrier-statement-line-matches/%E0%A4/unlink/?x=1'),
    '/API/v1/carrier-statement-line-matches/invalid/unlink/?x=1'
  );
  const ok = `/api/v1/carrier-statement-lines/${SHIPMENT}/matches`;
  assert.equal(matchRoute(ok), ok);
  assert.equal(matchRoute('/api/v1/carrier-statements/imports'), null);
  rejects(() => pathId('invalid'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(pathId(SHIPMENT.toUpperCase()), SHIPMENT);
});

test('AC-MAT-03-02 a line holds one active link; the same shipment replays', () => {
  assert.equal(linkDecision(null, SHIPMENT), 'CREATE');
  assert.equal(linkDecision({ shipment_id: SHIPMENT }, SHIPMENT), 'REPLAY');
  rejects(() => linkDecision({ shipment_id: 'other' }, SHIPMENT), 409, 'LINE_ALREADY_LINKED');
});

test('AC-MAT-03-03 only lines of a STAGED import without a blocking issue are matchable', () => {
  const line = { id: 'l', import_id: 'i', carrier_account_id: 'a' };
  assertMatchable({ ...line, status: 'WARNING', import_status: 'STAGED' });
  assertMatchable({ ...line, status: 'VALID', import_status: 'STAGED' });
  rejects(
    () => assertMatchable({ ...line, status: 'VALID', import_status: 'BLOCKED' }),
    409,
    'LINE_NOT_MATCHABLE'
  );
  rejects(
    () => assertMatchable({ ...line, status: 'ERROR', import_status: 'STAGED' }),
    409,
    'LINE_NOT_MATCHABLE'
  );
});

test('AC-MAT-03-04 tenant-wide search never grants a link; branch/warehouse grants do', () => {
  const scopes: OrderScopes = {
    tenantWide: true,
    branches: { all: true, ids: [] },
    warehouses: { all: false, ids: ['w1'] },
  };
  assert.equal(shipmentWritable(false, scopes, { branch_id: null, warehouse_id: 'w2' }), false);
  assert.equal(shipmentWritable(false, scopes, { branch_id: null, warehouse_id: null }), false);
  assert.equal(shipmentWritable(false, scopes, { branch_id: null, warehouse_id: 'w1' }), true);
  assert.equal(shipmentWritable(true, scopes, { branch_id: null, warehouse_id: null }), true);
});

test('AC-MAT-03-06 a write that keeps racing ends as a retryable 409 after three attempts', async () => {
  let attempts = 0;
  const db = {
    $transaction: async () => {
      attempts += 1;
      throw new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      });
    },
  };
  const service = new ManualMatchService(
    db as unknown as PrismaService,
    {} as unknown as RbacService
  );
  const actor = { merchantId: SHIPMENT, userId: SHIPMENT } as MatchActor;
  await assert.rejects(
    service.link(actor, SHIPMENT, { shipment_id: SHIPMENT, reason: 'abc' }, 'c'),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 409 &&
      err.code === 'CONFLICT' &&
      err.retryable === true
  );
  assert.equal(attempts, 3);
  // A canonical error (403, 404, 409) from inside the transaction is never retried.
  attempts = 0;
  db.$transaction = async () => {
    attempts += 1;
    throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'x');
  };
  await assert.rejects(service.unlink(actor, SHIPMENT, { reason: 'abc' }, 'c'));
  assert.equal(attempts, 1);
});
