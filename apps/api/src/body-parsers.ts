import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerRawImportUploadParser } from './raw-imports/raw-import-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview and the raw import upload read their own bodies to keep their
 * error envelopes (FEAT-ADR-01, FEAT-IMP-01 D2). The raw import cap defaults to the config default.
 */
export function applyBodyParsers(
  app: NestExpressApplication,
  maxAttachmentBytes: number,
  maxImportFileBytes = 10 * 1024 * 1024
): void {
  registerAddressBodyParser(app);
  registerRawImportUploadParser(app, { MAX_IMPORT_FILE_SIZE_BYTES: maxImportFileBytes });
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
