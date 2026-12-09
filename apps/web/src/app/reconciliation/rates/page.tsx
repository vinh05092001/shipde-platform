import { redirect } from 'next/navigation';

/**
 * SCR-RATE-01 entry (/reconciliation/rates). The screen opens on the claim policy tab; the tab bar
 * (`RatesTabs`) reaches the settlement policy tab (FEAT-CLP-01 D12, FEAT-SET-01 D15). The query
 * string is carried over, so a filtered address such as `?carrier_code=GHN` keeps its filters.
 */
export default async function RatesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value])
      query.append(key, item);
  }
  const search = query.toString();
  redirect(search ? `/reconciliation/rates/claims?${search}` : '/reconciliation/rates/claims');
}
