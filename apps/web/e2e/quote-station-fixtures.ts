import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { LEDGER_SESSION_ID, OPTION_ACCOUNT, allow } from './cod-ledger-harness';

export const station = {
  id: 1,
  name: 'Điểm gửi thử nghiệm',
  address: 'Đường thử nghiệm',
  lat: 10,
  lng: 106,
  ward: null,
  district: null,
  province: null,
};
export async function mockStations(page: Page, states = ['list']) {
  await mockStationConfig(page, true);
  const level = (canonical_code: string, carrier_identifier: string) => ({
    canonical_code,
    carrier_identifier,
  });
  await page.route('**/carrier-address-mappings/resolve?*', (route) => {
    expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({
      carrier_code: 'GHN',
      province_code: '79',
      district_code: '783',
      ward_code: '26734',
    });
    return route.fulfill({
      json: {
        data: {
          status: 'MAPPED',
          reason: null,
          unmapped_level: null,
          carrier_code: 'GHN',
          mapping_version: 'v1',
          effective_from: '2026-01-01T00:00:00Z',
          effective_to: null,
          source: 'GHN',
          resolved_at: '2026-12-11T01:00:00Z',
          province: level('79', '202'),
          district: level('783', '1462'),
          ward: level('26734', '0007'),
        },
        meta: { correlation_id: 'mapping' },
      },
    });
  });
  await page.route('**/carrier-accounts/*/stations?*', async (route) => {
    const url = new URL(route.request().url());
    expect(url.pathname).toBe('/api/v1/carrier-accounts/' + OPTION_ACCOUNT + '/stations');
    expect(url.search).toBe('?district_id=1462&ward_code=0007');
    expect(route.request().headers()['x-shipde-session']).toBe(LEDGER_SESSION_ID);
    const state = states.length > 1 ? states.shift() : states[0];
    if (state === 'outage')
      await expect(page.locator('#station-panel [data-slot="skeleton"]')).toHaveCount(2);
    if (state === 'permission' || state === 'outage' || state === 'disabled') {
      const status = state === 'permission' ? 422 : 503;
      allow(page, status);
      return route.fulfill({
        status,
        json: {
          error: {
            code:
              status === 422
                ? 'CARRIER_STATION_PERMISSION_REQUIRED'
                : state === 'disabled'
                  ? 'STATION_LOOKUP_DISABLED'
                  : 'CARRIER_UNAVAILABLE',
          },
        },
      });
    }
    return route.fulfill({
      json: {
        source: 'GHN station/get',
        fetched_at: '2026-12-11T01:00:00Z',
        stations:
          state === 'empty' ? [] : [{ ...station, id: 2, name: 'Điểm xa hơn', lat: 11 }, station],
      },
    });
  });
}

export async function mockStationConfig(page: Page, enabled: boolean, key: string | null = null) {
  await page.route('**/api/v1/ui-config', (route) => {
    expect(route.request().headers()['x-shipde-session']).toBe(LEDGER_SESSION_ID);
    expect(route.request().headers().authorization).toBeUndefined();
    return route.fulfill({ json: { data: { maps_embed_key: key, station_lookup: enabled } } });
  });
}

export async function warehouses(page: Page) {
  await page.route('**/api/v1/warehouses?*', (r) =>
    r.fulfill({
      json: {
        data: [
          {
            id: 'wh',
            name: 'Kho gửi',
            latitude: 10,
            longitude: 106,
            canonical_address: { province_code: '79', district_code: '783', ward_code: '26734' },
          },
        ],
      },
    })
  );
}

export async function checkStationList(page: Page) {
  const panel = page.getByRole('complementary', { name: 'Điểm gửi GHN gần kho' });
  await expect(panel.getByRole('listitem').first()).toContainText(station.name);
  const directions = panel.getByRole('link', { name: 'Chỉ đường' }).first();
  await expect(directions).toHaveAttribute('target', '_blank');
  await expect(directions).toHaveAttribute('rel', /noopener/);
  await expect(directions).toHaveAttribute(
    'href',
    'https://www.google.com/maps/dir/?api=1&destination=10%2C106'
  );
  await expect(panel.getByText('Nguồn: GHN · cập nhật 08:00').first()).toBeVisible();
  await expect(panel.getByText('0,0 km · đường chim bay')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Xem bản đồ' })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('#station-panel').analyze()).violations).toEqual(
    []
  );
}
