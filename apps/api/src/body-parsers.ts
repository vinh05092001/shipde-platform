import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerCredentialBodyParser } from './carrier-credentials/credential-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview and credential routes read their own bodies to keep their
 * error envelopes (FEAT-ADR-01, FEAT-CAR-05).
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerCredentialBodyParser(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
