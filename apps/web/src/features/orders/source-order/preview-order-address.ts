import type { AddressNormalizeInput } from '@shipde/contracts';
import { previewAddress } from '../../addresses/api';

/** Create keeps the district text but matches only province and ward on a two-tier release. */
export async function previewOrderAddress(input: AddressNormalizeInput) {
  const result = await previewAddress(input);
  if (result.status !== 'NOT_FOUND' || result.unmatched_level !== 'DISTRICT' || !input.ward)
    return result;

  const wards = await previewAddress({ province: input.province, ward: input.ward });
  // A ward under a different district on a three-tier release cannot confirm the typed district.
  return wards.reference_version === result.reference_version &&
    wards.candidates.length > 0 &&
    wards.candidates.every((candidate) => candidate.ward && candidate.district === null)
    ? wards
    : result;
}
