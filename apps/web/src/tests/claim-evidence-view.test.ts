import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimEvidenceChecklist } from '@shipde/contracts';
import { decodeEvidence } from '@/features/claim-evidence/evidence-decode';
import { itemNote, sourceLine, verdictLine } from '@/features/claim-evidence/evidence-view';
import { CLAIM, checklist, ok, source, unknownChecklist } from './claim-evidence-fixture';

// FEAT-CLM-02 Slice B (D14): what the evidence section says for a decoded checklist.
const read = (data: unknown): ClaimEvidenceChecklist => {
  const decoded = decodeEvidence(ok(data), CLAIM);
  assert.ok(decoded);
  return decoded.checklist;
};

test('AC-CLM-02-10: incomplete names the missing code; complete names the policy; items and sources', () => {
  const partial = read(checklist());
  const incomplete = verdictLine(partial.completeness);
  assert.equal(incomplete.tone, 'warn');
  assert.equal(incomplete.title, 'Còn thiếu 1 bằng chứng bắt buộc: Bảng kê của hãng');
  assert.match(incomplete.detail, /phiên bản 3, hiệu lực 01\/11\/2026 – không thời hạn/);
  assert.match(incomplete.detail, /Chỉ tính bằng chứng bạn được phép xem/);
  const complete = verdictLine({
    ...partial.completeness,
    verdict: 'COMPLETE',
    missing: [],
    policy: { ...(partial.completeness.policy as object), effective_to: '2027-01-31' } as never,
  });
  assert.equal(complete.tone, 'ok');
  assert.equal(complete.title, 'Đủ bằng chứng bắt buộc');
  assert.match(complete.detail, /01\/11\/2026 – 31\/01\/2027/);
  // Sources newest first as the API sent them: kind, short id and Vietnam time.
  const receipt = partial.items[4];
  assert.deepEqual(receipt.sources.map(sourceLine), [
    'Ảnh tải lên khi nhận hàng hoàn · 66666666 · 10:00 02/12/2026',
    'Phiếu nhận hàng hoàn có ảnh · 66666666 · 16:30 01/12/2026',
  ]);
  assert.equal(itemNote(receipt), null);
  // Unstored codes say Ship Dễ does not store them; a missing stored code says none yet.
  assert.equal(itemNote(partial.items[0]), 'Ship Dễ chưa lưu loại bằng chứng này.');
  assert.equal(itemNote(partial.items[5]), 'Chưa có bản ghi nào.');
  const truncated = { ...partial.items[3], truncated: true };
  assert.equal(itemNote(truncated), 'Chỉ hiện 20 bản ghi mới nhất; còn bản ghi khác.');
  assert.equal(read(unknownChecklist()).available_count, 0);
  assert.match(sourceLine(source('CARRIER_STATEMENT_ROW', 9) as never), /^Dòng bảng kê của hãng/);
});

test('AC-CLM-02-11: an UNKNOWN verdict gives one line per reason and nothing required', () => {
  const lines = new Set<string>();
  for (const reason of [
    'NO_APPROVED_POLICY',
    'POLICY_CONFLICT',
    'UNSUPPORTED_CLAIM_TYPE',
    'UNSUPPORTED_CARRIER',
    'POLICY_UNREADABLE',
  ]) {
    const unknown = read(unknownChecklist(reason));
    const line = verdictLine(unknown.completeness);
    assert.equal(line.tone, 'info');
    assert.equal(line.title, 'Chưa xác định được bằng chứng bắt buộc');
    assert.ok(unknown.items.every((i) => !i.required));
    lines.add(line.detail);
  }
  assert.equal(lines.size, 5);
});
