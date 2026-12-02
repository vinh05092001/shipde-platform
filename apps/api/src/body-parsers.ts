import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  registerAddressBodyParser,
  registerRouteJsonReader,
} from './addresses/address-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { registerClaimPolicyBodyParser } from './claim-policies/claim-policy-body-parser';
import { registerDraftBodyParser } from './drafts/drafts-body-parser';
import { registerImportUploadParser } from './imports/import-body-parser';
import { registerShipmentDraftBodyParser } from './shipment-drafts/shipment-draft-body-parser';

/** Connect carries one token of at most 4096 characters; 16 KB is ample (FEAT-CAR-02). */
const CARRIER_CONNECT_PATH = /^\/api\/v1\/carrier-accounts\/?$/i;
const CARRIER_CONNECT_LIMIT = 16 * 1024;

/**
 * Production body-parser order, shared by main.ts and HTTP specs: every route-scoped reader first
 * (import upload FEAT-IMP, drafts, address preview FEAT-ADR-01, claim policy create FEAT-CLP-01,
 * carrier connect FEAT-CAR-02, shipment drafts FEAT-SHP-01), each answering malformed or oversized
 * JSON with its canonical envelope, then the global JSON parser. Nest's 100 KB default would answer
 * 413 before the attachment size check (FEAT-COM-06). An unset import limit falls back to the import
 * reader's default.
 */
export function applyBodyParsers(
  app: NestExpressApplication,
  maxAttachmentBytes: number,
  maxImportFileBytes?: number
): void {
  registerImportUploadParser(app, {
    MAX_IMPORT_FILE_SIZE_BYTES: maxImportFileBytes ?? 10 * 1024 * 1024,
  });
  registerDraftBodyParser(app);
  registerAddressBodyParser(app);
  registerClaimPolicyBodyParser(app);
  registerRouteJsonReader(app, CARRIER_CONNECT_PATH, CARRIER_CONNECT_LIMIT);
  registerShipmentDraftBodyParser(app);
  app.useBodyParser('json', { limit: uploadBodyLimit(maxAttachmentBytes) });
}
