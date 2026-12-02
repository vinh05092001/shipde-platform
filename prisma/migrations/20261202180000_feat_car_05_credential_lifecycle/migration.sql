-- FEAT-CAR-05 A1: credential version lifecycle and rotation replay receipts.
-- Additive only. Existing versions become CURRENT; key_hash and fingerprint stay null.
-- AlterTable
ALTER TABLE "carrier_credential_versions" ADD COLUMN     "fingerprint" CHAR(64),
ADD COLUMN     "key_hash" CHAR(64),
ADD COLUMN     "retired_at" TIMESTAMPTZ,
ADD COLUMN     "status" VARCHAR(16) NOT NULL DEFAULT 'CURRENT';

-- CreateIndex
CREATE UNIQUE INDEX "carrier_credential_versions_merchant_id_key_hash_key" ON "carrier_credential_versions"("merchant_id", "key_hash");

-- Closed version states; a retired version holds no ciphertext (FEAT-CAR-05 D3).
ALTER TABLE "carrier_credential_versions" ADD CONSTRAINT "carrier_credential_versions_status_check"
  CHECK ("status" IN ('CURRENT', 'SUPERSEDED', 'REVOKED'));
ALTER TABLE "carrier_credential_versions" ADD CONSTRAINT "carrier_credential_versions_retired_check"
  CHECK ("status" = 'CURRENT' OR ("retired_at" IS NOT NULL AND "ciphertext" = ''));
