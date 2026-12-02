import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerRawImportUploadParser } from './raw-imports/raw-import-body-parser';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: route-scoped readers first, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06); the address preview (FEAT-ADR-01), claim policy create (FEAT-CLP-01) and the raw
 * import upload (FEAT-IMP-01 D2) read their own body to keep their canonical error envelope. The raw
 * import cap defaults to the config default.
 */
export function applyBodyParsers(
  app: NestExpressApplication,
  maxAttachmentBytes: number,
  maxImportFileBytes = 10 * 1024 * 1024
): void {
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerRawImportUploadParser(app, { MAX_IMPORT_FILE_SIZE_BYTES: maxImportFileBytes });
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
