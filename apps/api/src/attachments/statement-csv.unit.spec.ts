import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateUploadAttachmentDto } from './attachments.dto';

const csv = 'Mã vận đơn,Phí\r\n"SD,1",-3000\r\n';
const request = {
  entity_type: 'STATEMENT',
  entity_id: '1a1b1c1d-1e1f-4a1b-8c1d-1e1f2a2b2c2d',
  file_name: 'bang-ke.csv',
  mime_type: 'text/csv',
};

function validate(content: string | Buffer, changes: Record<string, string> = {}) {
  const bytes = typeof content === 'string' ? Buffer.from(content) : content;
  return validateUploadAttachmentDto(
    { ...request, ...changes, content_base64: bytes.toString('base64') },
    1_000_000
  );
}

test('accepts strict UTF-8 statement CSV and preserves the original bytes', () => {
  const bytes = Buffer.from('\uFEFF' + csv);
  const result = validate(bytes);
  assert.equal(result.valid, true);
  assert.deepEqual(result.buffer, bytes);
});

test('restricts CSV to the statement entity and the explicit CSV extension', () => {
  for (const entity_type of ['RETURN', 'CLAIM']) {
    assert.equal(validate(csv, { entity_type }).errorCode, 'INVALID_FILE_TYPE');
  }
  for (const file_name of ['bang-ke', 'bang-ke.xlsx']) {
    assert.equal(validate(csv, { file_name }).fields?.[0]?.code, 'EXTENSION_MISMATCH');
  }
});

test('rejects malformed, non-UTF-8, structurally invalid and formula-bearing CSV', () => {
  for (const content of [
    'Vận đơn,Phí\r\n"SD,1',
    'Vận đơn,Phí\r\nSD,1,2',
    'Vận đơn,Phí\r\nSD," =1+1"',
    'Vận đơn,Phí\r\nSD,\u00001',
    Buffer.from([0xff, 0xfe, 0x61, 0x00]),
  ]) {
    assert.equal(validate(content).fields?.[0]?.code, 'CORRUPTED_OR_INVALID_CONTENT');
  }
});
