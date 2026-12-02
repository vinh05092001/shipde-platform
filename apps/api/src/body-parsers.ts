import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';
import { registerStatusResolveBodyGuard } from './tracking-status-mapping/resolve-body-guard';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview (FEAT-ADR-01) and claim policy create (FEAT-CLP-01) read their
 * own body to keep their canonical 400/413 envelope; the tracking status resolve route takes no
 * body and rejects one canonically (FEAT-TRK-03).
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerStatusResolveBodyGuard(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
