import type { NestExpressApplication } from '@nestjs/platform-express';
import { registerAddressBodyParser } from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerRawImportUploadParser } from './raw-imports/raw-import-body-parser';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';
import { registerDraftBodyParser } from './drafts/drafts-body-parser';
import { registerImportUploadParser } from './imports/import-body-parser';
import { registerShipmentDraftBodyParser } from './shipment-drafts/shipment-draft-body-parser';
import { registerTrackingBodyGuard } from './tracking/tracking-body-guard';
import { registerTrackingPathGuard } from './tracking/tracking-path-guard';
import {
  registerClaimEvidenceBodyGuard,
  registerClaimEvidencePathGuard,
} from './claim-evidence/claim-evidence-guards';

/**
 * Production body-parser order, shared by main.ts and HTTP specs: the tracking path guard first
 * (an undecodable shipment id becomes a fixed unknown id, FEAT-TRK-04 D6), then every route-scoped reader
 * (import upload FEAT-IMP, drafts, address preview FEAT-ADR-01, claim policy create FEAT-CLP-01,
 * shipment drafts FEAT-SHP-01, raw import upload FEAT-IMP-01 D2, the body-free shipment tracking
 * read FEAT-TRK-04 and the claim evidence read FEAT-CLM-02, each with its own path guard), each answering malformed or oversized JSON with its canonical envelope, then
 * the global JSON parser. Nest's 100 KB default would answer 413 before the attachment size check
 * (FEAT-COM-06). An unset import limit falls back to the config default.
 */
export function applyBodyParsers(
  app: NestExpressApplication,
  maxAttachmentBytes: number,
  maxImportFileBytes?: number
): void {
  const importFileBytes = maxImportFileBytes ?? 10 * 1024 * 1024;
  registerTrackingPathGuard(app);
  registerClaimEvidencePathGuard(app);
  registerImportUploadParser(app, { MAX_IMPORT_FILE_SIZE_BYTES: importFileBytes });
  registerDraftBodyParser(app);
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerShipmentDraftBodyParser(app);
  registerRawImportUploadParser(app, { MAX_IMPORT_FILE_SIZE_BYTES: importFileBytes });
  registerTrackingBodyGuard(app);
  registerClaimEvidenceBodyGuard(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
