import { redirect } from 'next/navigation';

/**
 * SCR-RATE-01 entry (/reconciliation/rates). The screen opens on the claim policy tab; the tab bar
 * (`RatesTabs`) reaches the settlement policy tab (FEAT-CLP-01 D12, FEAT-SET-01 D15).
 */
export default function RatesPage() {
  redirect('/reconciliation/rates/claims');
}
