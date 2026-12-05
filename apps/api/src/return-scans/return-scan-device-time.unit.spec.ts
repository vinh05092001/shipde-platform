import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { parseDeviceTime } from './return-scan-device-time';
import { keyedScan, scanInput } from './return-scan-input';

const NOW = new Date('2026-12-04T10:00:00.000Z');
const KEY = 'scan-0001-offline-queue';

function refused(body: unknown): string[] {
  try {
    scanInput(body, NOW);
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.code, 'VALIDATION_ERROR');
    // No submitted value is echoed back.
    assert.equal(JSON.stringify(e.getResponse()).includes('1999'), false);
    return (e.fields ?? []).map((f) => `${f.field}:${f.code}`);
  }
  return [];
}

describe('FEAT-RET-02 A2 device scan time input', () => {
  it('AC-RET-02-06: a device time with an offset is kept as its UTC instant and joins the hash only when sent', () => {
    assert.deepEqual(
      scanInput({ waybill: 'ghn123', device_scanned_at: '2026-12-04T15:30:00.1234+07:00' }, NOW),
      { waybill: 'GHN123', device_scanned_at: '2026-12-04T08:30:00.123Z' }
    );
    // A scan without it is exactly the A1 input, so A1 keys keep their request hash.
    const plain = scanInput({ waybill: 'GHN123' }, NOW);
    assert.deepEqual(plain, { waybill: 'GHN123' });
    assert.equal(
      keyedScan(KEY, plain).receipt_request_hash,
      createHash('sha256').update('{"waybill":"GHN123"}').digest('hex')
    );
    const at = (device_scanned_at: string) =>
      keyedScan(KEY, scanInput({ waybill: 'GHN123', device_scanned_at }, NOW)).receipt_request_hash;
    // One instant in two spellings is one request; another instant is another request.
    assert.equal(at('2026-12-04T08:30:00Z'), at('2026-12-04T15:30:00.000+07:00'));
    assert.notEqual(at('2026-12-04T08:30:00Z'), at('2026-12-04T08:31:00Z'));
    assert.notEqual(at('2026-12-04T08:30:00Z'), keyedScan(KEY, plain).receipt_request_hash);
  });

  it('AC-RET-02-07: a device time that is not an offset date-time or outside the window is refused', () => {
    for (const bad of [
      '2026-12-04T08:30:00',
      '2026-12-04 08:30:00Z',
      '2026-02-30T08:30:00Z',
      '2026-12-04T24:00:00Z',
      '2026-12-04T08:30:60Z',
      '2026-12-04T08:30:00+24:00',
      'yesterday',
      1764837000000,
      null,
    ])
      assert.deepEqual(
        refused({ waybill: 'GHN123', device_scanned_at: bad }),
        ['device_scanned_at:INVALID'],
        String(bad)
      );
    // More than 5 minutes ahead of the server, or more than 30 days behind it.
    assert.deepEqual(refused({ waybill: 'GHN123', device_scanned_at: '2026-12-04T10:05:01Z' }), [
      'device_scanned_at:INVALID',
    ]);
    assert.deepEqual(refused({ waybill: 'GHN123', device_scanned_at: '2026-11-04T09:59:59Z' }), [
      'device_scanned_at:INVALID',
    ]);
    assert.deepEqual(refused({ waybill: 'GHN123', device_scanned_at: '1999-01-01T00:00:00Z' }), [
      'device_scanned_at:INVALID',
    ]);
    // The edges of the window are accepted.
    assert.deepEqual(refused({ waybill: 'GHN123', device_scanned_at: '2026-12-04T10:05:00Z' }), []);
    assert.deepEqual(refused({ waybill: 'GHN123', device_scanned_at: '2026-11-04T10:00:00Z' }), []);
    assert.equal(
      parseDeviceTime('2028-02-29T00:00:00-01:30')?.toISOString(),
      '2028-02-29T01:30:00.000Z'
    );
  });
});
