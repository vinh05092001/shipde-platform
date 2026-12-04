import { registerBodyFreeGuard } from '../tracking/tracking-body-guard';

/**
 * The expected-fee and fee-discrepancy (FEAT-AUD-03) reads as Express matches them:
 * case-insensitive, optional trailing slash.
 */
const EXPECTED_FEE_PATH = /^\/api\/v1\/shipments\/[^/]+\/(?:expected-fee|fee-discrepancies)\/?$/i;

/** D9: the expected-fee read takes no body; a GET with one gets the canonical 400, unread. */
export function registerExpectedFeeBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  registerBodyFreeGuard(app, EXPECTED_FEE_PATH, 'Yêu cầu xem cước không nhận nội dung');
}
