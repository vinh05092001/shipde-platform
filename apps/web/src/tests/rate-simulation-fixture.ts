import type { SimulationQuery } from '@/features/rate-simulation/simulation-form';
import { stored } from './rate-versions-fixture';

// FEAT-RATE-05 Slice B1: GX-03 and GX-04 on GOLD-1 as GET /rates/versions/{id}/simulation answers.
export const gx03Query: SimulationQuery = {
  id: stored.id,
  input: {
    zone: 'INTRA_PROVINCE',
    actual_weight_g: 3200,
    dimensions_cm: { length: 10, width: 10, height: 10 },
  },
};

export const gx03 = {
  rate_version: stored,
  input: gx03Query.input,
  calculation: {
    outcome: 'CALCULATED',
    incomplete_reason: null,
    volumetric_g: 200,
    chargeable_g: 3200,
    rounded_g: 3500,
    bracket: { up_to_g: 2000, fee_vnd: 22000 },
    extra_steps: { step_g: 500, fee_vnd: 2500, count: 3 },
    fee_vnd: 29500,
    pre_tax_vnd: 29500,
    vat_vnd: 2360,
    total_vnd: 31860,
  },
};

export const gx04Query: SimulationQuery = {
  id: stored.id,
  input: { zone: 'INTER_REGION', actual_weight_g: 1400, dimensions_cm: null },
};

export const gx04 = {
  rate_version: stored,
  input: gx04Query.input,
  calculation: {
    outcome: 'DATA_INCOMPLETE',
    incomplete_reason: 'ABOVE_LAST_BRACKET',
    volumetric_g: null,
    chargeable_g: 1400,
    rounded_g: 1500,
    bracket: { up_to_g: 1000, fee_vnd: 35000 },
    extra_steps: null,
    fee_vnd: null,
    pre_tax_vnd: null,
    vat_vnd: null,
    total_vnd: null,
  },
};

export const body = (data: unknown) => ({ data, meta: { correlation_id: 'corr-sim' } });
