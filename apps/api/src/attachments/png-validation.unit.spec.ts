import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateUploadAttachmentDto } from './attachments.dto';
import { body, png } from './upload.unit-support';

test('AC-COM-06-04 rejects dangerous extensions, MIME types and disguised content', () => {
  for (const change of [
    ...['exe', 'html', 'svg', 'sh'].map((ext) => ({ file_name: 'file.' + ext })),
    ...['application/zip', 'image/jpeg', 'image/svg+xml', 'text/html'].map((mime_type) => ({
      mime_type,
    })),
    { content_base64: Buffer.from('%PDF-1.4').toString('base64') },
    { content_base64: Buffer.concat([png, Buffer.from('<script')]).toString('base64') },
  ]) {
    const result = validateUploadAttachmentDto({ ...body, ...change }, 1024);
    assert.equal(result.valid, false);
    assert.equal(result.errorCode, 'INVALID_FILE_TYPE');
  }
});
test('AC-COM-06-05 enforces the decoded size limit', () => {
  const result = validateUploadAttachmentDto(body, png.length - 1);
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, 'FILE_TOO_LARGE');
});
test('AC-COM-06-06 rejects empty content', () => {
  const result = validateUploadAttachmentDto({ ...body, content_base64: '' }, 1024);
  assert.equal(result.valid, false);
  assert.equal(result.errorCode, 'EMPTY_FILE');
});
