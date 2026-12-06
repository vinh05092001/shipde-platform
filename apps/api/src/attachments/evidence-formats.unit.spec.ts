import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { validateUploadAttachmentDto } from './attachments.dto';
import { formatBody, jpeg, webp } from './format.unit-support';
import { fixture, png } from './upload.unit-support';

const cases = [
  { mime: 'image/jpeg', name: 'damage.JPG', bytes: jpeg },
  { mime: 'image/webp', name: 'damage.webp', bytes: webp() },
];

test('AC-COM-06-01 stores JPEG and WebP return evidence under the canonical media type', async () => {
  for (const { mime, name, bytes } of cases) {
    const f = fixture();
    const types: string[] = [];
    f.storage.putObject = async (key: string, data: Buffer, type?: string) => {
      f.objects.set(key, data);
      types.push(String(type));
    };
    const dto = formatBody(` ${mime.toUpperCase()} `, name, bytes);
    const checked = validateUploadAttachmentDto(dto, 1024);
    assert.equal(checked.valid, true, mime);
    const result = await f.upload(dto, undefined, checked.buffer);
    assert.equal(result.mime_type, mime);
    assert.deepEqual(types, [mime]);
    assert.deepEqual(f.objects.get(result.storage_key), bytes);
    assert.deepEqual(f.counts(), [1, 1, 1, 1]);
  }
});

test('AC-COM-06-02 accepts a matching client checksum for a WebP', async () => {
  const bytes = cases[1].bytes;
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const dto = { ...formatBody('image/webp', 'damage.webp', bytes), checksum_sha256: checksum };
  assert.equal(validateUploadAttachmentDto(dto, 1024).valid, true);
  const f = fixture();
  assert.equal((await f.upload(dto, undefined, bytes)).checksum_sha256, checksum);
});

test('AC-COM-06-04 rejects a mismatched extension or content per format', () => {
  const rejections: [ReturnType<typeof formatBody>, string][] = [
    [formatBody('image/jpeg', 'damage.png', jpeg), 'EXTENSION_MISMATCH'],
    [formatBody('image/webp', 'damage.jpg', cases[1].bytes), 'EXTENSION_MISMATCH'],
    [formatBody('image/jpeg', 'damage.jpeg', png), 'CORRUPTED_OR_INVALID_CONTENT'],
    [formatBody('image/png', 'damage', jpeg), 'CORRUPTED_OR_INVALID_CONTENT'],
    [formatBody('image/webp', 'damage.webp', webp('VP9 ')), 'CORRUPTED_OR_INVALID_CONTENT'],
    [
      formatBody('image/webp', 'damage.webp', Buffer.concat([webp(), Buffer.from([0])])),
      'CORRUPTED_OR_INVALID_CONTENT',
    ],
    [formatBody('image/gif', 'damage.gif', jpeg), 'INVALID_MIME_TYPE'],
  ];
  for (const [dto, code] of rejections) {
    const result = validateUploadAttachmentDto(dto, 1024);
    assert.equal(result.errorCode, 'INVALID_FILE_TYPE', `${dto.mime_type} ${dto.file_name}`);
    assert.equal(result.fields?.[0].code, code, `${dto.mime_type} ${dto.file_name}`);
  }
});

test('AC-COM-06-05 enforces the size limit on a JPEG before its content gate', () => {
  const result = validateUploadAttachmentDto(
    formatBody('image/jpeg', 'damage.jpg', jpeg),
    jpeg.length - 1
  );
  assert.equal(result.errorCode, 'FILE_TOO_LARGE');
});

test('AC-COM-06-04 refuses bytes that do not match the declared PDF type', () => {
  for (const mime of ['application/pdf', ' Application/PDF ']) {
    const result = validateUploadAttachmentDto(formatBody(mime, 'proof.pdf', jpeg), 1024);
    assert.equal(result.errorCode, 'INVALID_FILE_TYPE', mime);
    assert.equal(result.fields?.[0].field, 'content_base64', mime);
    assert.equal(result.fields?.[0].code, 'CORRUPTED_OR_INVALID_CONTENT', mime);
  }
});

test('AC-COM-06-06 rejects an empty WebP', () => {
  const result = validateUploadAttachmentDto(
    formatBody('image/webp', 'damage.webp', Buffer.alloc(0)),
    1024
  );
  assert.equal(result.errorCode, 'EMPTY_FILE');
});
