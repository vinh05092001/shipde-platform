import { redirect } from 'next/navigation';

/**
 * SCR-RATE-01 entry (/reconciliation/rates). Claim policy is the only tab built so far, so the
 * rates screen opens on it; other tabs replace this redirect with their own shell (FEAT-CLP-01 D12).
 */
export default function RatesPage() {
  redirect('/reconciliation/rates/claims');
}
