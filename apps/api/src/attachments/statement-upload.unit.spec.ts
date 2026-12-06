import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateUploadAttachmentDto } from './attachments.dto';
import { png } from './upload.unit-support';

const statement = {
  file_name: 'bang-ke.png',
  mime_type: 'image/png',
  content_base64: png.toString('base64'),
  entity_type: 'STATEMENT',
  entity_id: '1a1b1c1d-1e1f-4a1b-8c1d-1e1f2a2b2c2d',
};

test('statement evidence accepts the existing image formats and requires a statement UUID', () => {
  const accepted = validateUploadAttachmentDto(statement, 1024);
  assert.equal(accepted.valid, true);
  assert.deepEqual(accepted.buffer, png);
  const bad = validateUploadAttachmentDto({ ...statement, entity_id: 'not-an-id' }, 1024);
  assert.equal(bad.valid, false);
  assert.ok(bad.fields?.some((field) => field.field === 'entity_id'));
});

test('discrepancy images require a UUID and do not inherit statement CSV', () => {
  const input = { ...statement, entity_type: ' discrepancy ' };
  assert.equal(validateUploadAttachmentDto(input, 1024).valid, true);
  assert.ok(
    validateUploadAttachmentDto({ ...input, entity_id: 'not-a-finding' }, 1024).fields?.some(
      (field) => field.field === 'entity_id'
    )
  );
  assert.equal(
    validateUploadAttachmentDto(
      { ...input, file_name: 'bank.csv', mime_type: 'text/csv', content_base64: 'eCx5Cg==' },
      1024
    ).valid,
    false
  );
});
