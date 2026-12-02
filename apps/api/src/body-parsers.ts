import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { ATTACHMENT_UPLOAD_PATHS, uploadBodyLimit } from './attachments/attachments.dto';
import { registerJsonUploadParser } from './imports/import-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview and attachment upload read their own bodies to keep the
 * canonical error envelope on malformed or oversized JSON (FEAT-ADR-01, FEAT-COM-06).
 */
export function applyBodyParsers(app: NestExpressApplication, maxAttachmentBytes: number): void {
  const uploadLimit = uploadBodyLimit(maxAttachmentBytes);
  registerAddressBodyParser(app);
  registerJsonUploadParser(app, ATTACHMENT_UPLOAD_PATHS, uploadLimit);
  app.useBodyParser('json', { limit: uploadLimit });
}
