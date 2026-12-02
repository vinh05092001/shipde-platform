import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';
import { registerDraftBodyParser } from './drafts/drafts-body-parser';
import { registerImportUploadParser } from './imports/import-body-parser';
import { registerSavedViewBodyParser } from './lists/saved-view-body-parser';
import { registerSavedViewPathGuard } from './lists/saved-view-path-guard';
import { registerShipmentDraftBodyParser } from './shipment-drafts/shipment-draft-body-parser';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: every route-scoped reader first
 * (import upload FEAT-IMP, drafts, address preview FEAT-ADR-01, claim policy create FEAT-CLP-01, saved
 * list view create FEAT-COM-02, shipment drafts FEAT-SHP-01),
 * each answering malformed or oversized JSON with its canonical envelope, then the global JSON
 * parser. Nest's 100 KB default would answer 413 before the attachment size check (FEAT-COM-06).
 * An unset import limit falls back to the import reader's default. The saved view path guard runs
 * first, so an undecodable list key or view id reaches the saved view routes as an unknown value.
 */
export function applyBodyParsers(
  app: NestExpressApplication,
  maxAttachmentBytes: number,
  maxImportFileBytes?: number
): void {
  registerSavedViewPathGuard(app);
  registerImportUploadParser(app, {
    MAX_IMPORT_FILE_SIZE_BYTES: maxImportFileBytes ?? 10 * 1024 * 1024,
  });
  registerDraftBodyParser(app);
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerSavedViewBodyParser(app);
  registerShipmentDraftBodyParser(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
