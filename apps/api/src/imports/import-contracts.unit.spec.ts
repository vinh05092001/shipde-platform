import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchUpload, type BranchPreview } from './import-contracts.typecheck';
import { importsFixture } from './imports-fixture.test';

test('COM-04-01: a typed branch upload returns its mapping and revision', async () => {
  const f = importsFixture();
  const { record } = await f.upload(Buffer.from(branchUpload.content), {
    mime: branchUpload.mime_type,
  });
  const preview: BranchPreview = (await f.service.getImportDetail(record.id, f.merchantId))
    .data as BranchPreview;
  assert.ok(preview.mapping.length);
  assert.deepEqual(
    preview.revisions.map((revision) => revision.id),
    [record.id]
  );
});
