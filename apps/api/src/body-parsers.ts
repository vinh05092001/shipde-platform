import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerWebhookBodyReader } from './carrier-webhooks/webhook-body-reader';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview (FEAT-ADR-01) and claim policy create (FEAT-CLP-01) read their
 * own body to keep their canonical 400/413 envelope; carrier webhooks keep their exact signed bytes
 * (FEAT-TRK-01).
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerWebhookBodyReader(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
