import { registerBodyFreeGuard } from '../tracking/tracking-body-guard';

/** The audit run create and read as Express matches them: case-insensitive, optional trailing slash. */
const CREATE_PATH = /^\/api\/v1\/shipments\/[^/]+\/audit-runs\/?$/i;
const READ_PATH = /^\/api\/v1\/audit-runs\/[^/]+\/?$/i;

/** D9: both routes take no body; one sent gets the canonical 400, unread. */
export function registerAuditRunBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  registerBodyFreeGuard(app, CREATE_PATH, 'Yêu cầu chạy đối soát không nhận nội dung', 'POST');
  registerBodyFreeGuard(app, READ_PATH, 'Yêu cầu xem lần đối soát không nhận nội dung');
}
