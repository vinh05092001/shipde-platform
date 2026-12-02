import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerCredentialBodyParser } from './carrier-credentials/credential-body-parser';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview (FEAT-ADR-01), claim policy create (FEAT-CLP-01) and
 * credential (FEAT-CAR-05) routes read their own body to keep their canonical 400/413 envelope.
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerCredentialBodyParser(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
