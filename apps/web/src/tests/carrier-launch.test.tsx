import { doesNotMatch, match } from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CarrierSetup } from '@/features/carriers/accounts/CarrierSetup';
import { CarrierCard } from '@/features/carriers/catalog/CarrierCard';
import { CarrierServiceList } from '@/features/carriers/catalog/CarrierServiceList';
import type { CarrierResponse } from '@/features/carriers/catalog/types';

const jt: CarrierResponse = {
  id: 'fixture-jt',
  code: 'JT',
  name: 'J&T Express',
  logo_url: null,
  is_active: true,
  evidence_level: 'CONFIRMATION_REQUIRED',
  description: 'Dịch vụ vận chuyển',
  catalog_revision: 'fixture',
};

test('an active J&T catalog entry advertises only upcoming ShipDe integration', () => {
  const card = renderToStaticMarkup(<CarrierCard carrier={jt} onViewServices={() => {}} />);
  match(card, /Tích hợp ShipDe: Sắp ra mắt/);
  match(card, /Danh mục hãng: Đang hoạt động/);
  match(card, /view-services-JT/);

  const ghn = renderToStaticMarkup(<CarrierCard carrier={{ ...jt, code: 'GHN' }} />);
  doesNotMatch(ghn, /Sắp ra mắt|carrier-launch-status/);
});

test('J&T service details and merchant setup keep discovery without collecting credentials', () => {
  const details = renderToStaticMarkup(
    <CarrierServiceList
      carrierCode="JT"
      carrierName={jt.name}
      evidenceLevel={jt.evidence_level}
      services={[]}
      isOpen
      onClose={() => {}}
    />
  );
  match(details, /Tích hợp ShipDe: Sắp ra mắt/);
  match(details, /Danh mục dịch vụ chỉ để tham khảo/);

  const setup = renderToStaticMarkup(<CarrierSetup codes={['JT']} onOpen={() => {}} />);
  match(setup, /Tích hợp ShipDe: Sắp ra mắt/);
  match(setup, /Xem khả năng của J&amp;T Express/);
  doesNotMatch(setup, /<input|type="password"|Kết nối tài khoản J&amp;T/);
});

test('GHTK and Viettel Post are also shown as coming soon, GHN is not', () => {
  for (const [code, name] of [
    ['GHTK', 'Giao Hàng Tiết Kiệm'],
    ['VIETTEL_POST', 'Viettel Post'],
  ] as const) {
    const card = renderToStaticMarkup(<CarrierCard carrier={{ ...jt, code, name }} />);
    match(card, /Tích hợp ShipDe: Sắp ra mắt/);
    if (code === 'GHTK') {
      match(card, /có thể kiểm tra token GHTK/);
      match(card, /Gửi vận đơn qua ShipDe chưa ra mắt/);
    } else {
      match(card, new RegExp(`ShipDe chưa mở kết nối ${name}`));
    }
  }
  const setup = renderToStaticMarkup(
    <CarrierSetup codes={['GHTK', 'VIETTEL_POST', 'JT']} onOpen={() => {}} />
  );
  match(setup, /(Tích hợp ShipDe: Sắp ra mắt[\s\S]*){3}/);
});
