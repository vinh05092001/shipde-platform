import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  registerAddressBodyParser,
  registerRouteJsonReader,
} from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';

/** Connect carries one token of at most 4096 characters; 16 KB is ample (FEAT-CAR-02). */
const CARRIER_CONNECT_PATH = /^\/api\/v1\/carrier-accounts\/?$/i;
const CARRIER_CONNECT_LIMIT = 16 * 1024;

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview (FEAT-ADR-01), claim policy create (FEAT-CLP-01) and carrier
 * connect (FEAT-CAR-02) read their own bodies to keep their canonical 400/413 envelopes.
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerRouteJsonReader(app, CARRIER_CONNECT_PATH, CARRIER_CONNECT_LIMIT);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
