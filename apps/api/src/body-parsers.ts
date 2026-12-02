import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser, registerJsonBodyReader } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import {
  SERVICEABILITY_BODY_LIMIT,
  SERVICEABILITY_PATH,
} from './serviceability/serviceability-input';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview (FEAT-ADR-01) and the serviceability check (FEAT-AVL-01) read
 * their own bodies to keep their error envelope.
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  registerAddressBodyParser(app);
  registerJsonBodyReader(app, SERVICEABILITY_PATH, SERVICEABILITY_BODY_LIMIT);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
