import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  candidateCodes,
  candidateLabel,
  missingLevelsNote,
  notFoundMessage,
  resolutionOf,
  toPreviewBody,
  validateDraft,
  type AddressCandidate,
} from '@/features/addresses/address-state';
import { AddressNormalizeField } from '@/features/addresses/AddressNormalizeField';
import { AddressRequestProblem } from '@/features/addresses/AddressRequestProblem';

// FEAT-ADR-01 Slice B (AC-ADR-01-12): pure outcome rules and the static states of the picker.
const BEN_NGHE: AddressCandidate = {
  province: { code: '79', name: 'Thành phố Hồ Chí Minh' },
  district: { code: '760', name: 'Quận 1' },
  ward: { code: '26734', name: 'Phường Bến Nghé' },
};
const result = (status: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND', candidates: AddressCandidate[]) => ({
  status,
  requires_confirmation: status === 'AMBIGUOUS',
  unmatched_level: status === 'NOT_FOUND' ? ('DISTRICT' as const) : null,
  candidates,
  reference_version: 'A1-SEED-1',
});

test('validation applies to the trimmed body and blank optional levels are omitted', () => {
  assert.deepEqual(Object.keys(validateDraft({ province: '  ', district: '', ward: '' })), [
    'province',
  ]);
  const long = 'ệ'.repeat(129);
  assert.ok(validateDraft({ province: 'HCM', district: long, ward: '' }).district);
  assert.deepEqual(validateDraft({ province: 'HCM', district: 'ệ'.repeat(128), ward: '' }), {});
  assert.deepEqual(validateDraft({ province: 'HCM', district: ' '.repeat(129), ward: '' }), {});
  assert.deepEqual(
    validateDraft({ province: ` HCM${' '.repeat(128)}`, district: '', ward: '' }),
    {}
  );
  assert.deepEqual(toPreviewBody({ province: ' Tp HCM ', district: ' ', ward: 'P. Bến Nghé ' }), {
    province: 'Tp HCM',
    ward: 'P. Bến Nghé',
  });
});

test('only one candidate or an explicit choice confirms an address', () => {
  assert.deepEqual(resolutionOf(null, null), { status: 'UNCHECKED' });
  const twoWards = result('AMBIGUOUS', [BEN_NGHE, { ...BEN_NGHE, ward: { code: '1', name: 'X' } }]);
  assert.deepEqual(resolutionOf(twoWards, null), { status: 'NEEDS_CHOICE', candidate_count: 2 });
  assert.deepEqual(resolutionOf(twoWards, BEN_NGHE), {
    status: 'CONFIRMED',
    candidate: BEN_NGHE,
    reference_version: 'A1-SEED-1',
  });
  assert.equal(resolutionOf(result('MATCHED', [BEN_NGHE]), null).status, 'CONFIRMED');
  assert.deepEqual(resolutionOf(result('NOT_FOUND', []), null), {
    status: 'NOT_FOUND',
    unmatched_level: 'DISTRICT',
  });
  assert.equal(candidateLabel(BEN_NGHE), 'Phường Bến Nghé, Quận 1, Thành phố Hồ Chí Minh');
  assert.equal(candidateCodes({ ...BEN_NGHE, district: null, ward: null }), '79');
  assert.match(notFoundMessage('WARD'), /chính tả phường\/xã/);
  assert.doesNotMatch(notFoundMessage('WARD'), /để trống/);
  assert.equal(missingLevelsNote(BEN_NGHE), null);
  assert.match(missingLevelsNote({ ...BEN_NGHE, ward: null }) ?? '', /chưa có phường\/xã/);
});

test('initial and failure states render with labels and no fake outcome', () => {
  const empty = renderToStaticMarkup(<AddressNormalizeField idPrefix="recipient" />);
  const forId = /for="([^"]+)"/.exec(empty)?.[1] ?? '';
  assert.ok(forId && empty.includes(`id="${forId}"`), 'label is wired to its input');
  assert.match(empty, /data-testid="recipient-normalize"/);
  assert.match(empty, /Kiểm tra địa chỉ/);
  assert.doesNotMatch(empty, /Đã xác nhận/);
  const forbidden = renderToStaticMarkup(
    <AddressRequestProblem error={{ status: 403, fields: {} }} onRetry={() => {}} />
  );
  assert.match(forbidden, /order:view_create/);
  assert.doesNotMatch(forbidden, /Thử lại/);
  const outage = renderToStaticMarkup(
    <AddressRequestProblem
      error={{ status: 503, correlationId: 'corr-1', fields: {} }}
      onRetry={() => {}}
    />
  );
  assert.match(outage, /corr-1/);
  assert.match(outage, /Thử lại/);
});

test('a level the host saves as required is labelled required, not "(không bắt buộc)"', () => {
  const html = renderToStaticMarkup(
    <AddressNormalizeField idPrefix="warehouse-pickup" requiredFields={['district']} />
  );
  assert.match(html, /Quận\/Huyện \*/);
  assert.match(html, /Phường\/Xã \(không bắt buộc\)/);
  assert.equal((html.match(/aria-required="true"/g) ?? []).length, 2);
  const plain = renderToStaticMarkup(<AddressNormalizeField idPrefix="order" />);
  assert.match(plain, /Quận\/Huyện \(không bắt buộc\)/);
});
