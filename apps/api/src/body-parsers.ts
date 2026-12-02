import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { registerRateContractBodyParser } from './rate-contracts/rate-contract-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview and contract registration read their own bodies to keep
 * their error envelopes (FEAT-ADR-01, FEAT-RATE-01 D8).
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerRateContractBodyParser(app, maxAttachmentBytes);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
