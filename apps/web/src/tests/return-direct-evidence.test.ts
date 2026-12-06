import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeReturnDirectEvidence,
  isPngBytes,
  sha256Hex,
  sha256PureJsHex,
  validateCaptureInput,
} from '@/features/return-direct-evidence/return-direct-evidence-api';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const SHA = 'c'.repeat(64);

describe('return-direct-evidence-api', () => {
  it('validates PNG magic header, exact image/png mime_type, and 64-hex checksum', () => {
    assert.equal(
      isPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      true
    );
    assert.equal(
      isPngBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])),
      false
    );

    assert.equal(
      validateCaptureInput({
        fileName: 'parcel.png',
        mimeType: 'image/png',
        contentBase64: 'iVBORw0KGgo=',
        checksumSha256: SHA,
      }),
      null
    );
    assert.notEqual(
      validateCaptureInput({
        fileName: 'parcel.jpg',
        mimeType: 'image/jpeg',
        contentBase64: 'AAAA',
      }),
      null
    );
    assert.notEqual(
      validateCaptureInput({
        fileName: 'parcel.png',
        mimeType: 'image/png',
        contentBase64: 'AAAA',
        checksumSha256: ` ${SHA}`,
      }),
      null
    );
  });

  it('decodes immutable ReturnDirectEvidence strictly and rejects unknown keys or non-PNG mime', () => {
    const ev = decodeReturnDirectEvidence({
      id: UUID_1,
      return_id: UUID_2,
      attachment_id: UUID_3,
      waybill: 'GHNRET001',
      actor_user_id: UUID_4,
      server_captured_at: '2026-12-06T01:30:00.000Z',
      checksum_sha256: SHA,
      file_size: 4096,
      mime_type: 'image/png',
    });
    assert.equal(ev.waybill, 'GHNRET001');

    assert.throws(() =>
      decodeReturnDirectEvidence({
        ...ev,
        storage_key: 'private/leak',
      })
    );
    assert.throws(() =>
      decodeReturnDirectEvidence({
        ...ev,
        mime_type: 'image/jpeg',
      })
    );
  });

  it('computes identical FIPS 180-4 SHA-256 hex via pure-JS fallback and WebCrypto', async () => {
    const empty = new Uint8Array([]);
    assert.equal(
      sha256PureJsHex(empty),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    const abc = new TextEncoder().encode('abc');
    assert.equal(
      sha256PureJsHex(abc),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    assert.equal(await sha256Hex(abc), sha256PureJsHex(abc));
  });
});
