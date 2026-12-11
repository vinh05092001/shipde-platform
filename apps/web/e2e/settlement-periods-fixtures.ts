export const PERIOD_OPEN_ID = '00000000-0000-4000-8000-0000000000p1'.replace('p', 'a');
export const PERIOD_CLOSED_ID = '00000000-0000-4000-8000-0000000000p2'.replace('p', 'a');
const CARRIER_ACC_ID = '00000000-0000-4000-8000-0000000000c1';
export const ACTOR_ID = '00000000-0000-4000-8000-000000000011';

export const openPeriod = {
  id: PERIOD_OPEN_ID,
  carrier_account_id: CARRIER_ACC_ID,
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  status: 'OPEN',
  closed_at: null,
  closed_by: null,
  created_by: ACTOR_ID,
  created_at: '2026-11-01T00:00:00.000Z',
};

export const closedPeriod = {
  id: PERIOD_CLOSED_ID,
  carrier_account_id: CARRIER_ACC_ID,
  period_start: '2026-10-01',
  period_end: '2026-10-31',
  status: 'CLOSED',
  closed_at: '2026-11-02T03:00:00.000Z',
  closed_by: ACTOR_ID,
  created_by: ACTOR_ID,
  created_at: '2026-10-01T00:00:00.000Z',
};

export const accountLabel = 'GHN · Kho miền Bắc · …0000c1';
export const accountOptions = {
  data: [
    {
      id: CARRIER_ACC_ID,
      carrier_code: 'GHN',
      alias: 'Kho miền Bắc',
      environment: 'production',
      permission_profile: 'ACTION',
      status: 'ACTIVE',
      warehouse_id: null,
    },
  ],
  meta: { correlation_id: 'corr-account-options', page: 1, page_size: 200 },
};
