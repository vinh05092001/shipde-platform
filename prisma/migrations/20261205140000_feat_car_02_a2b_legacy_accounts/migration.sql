-- FEAT-CAR-02 A2b (D21): legacy carrier accounts stay unverified; alias is unique per tenant + carrier.
-- Safe on existing rows and on a rerun: no row is deleted, merged or re-keyed, and every step is
-- guarded so applying the file twice changes nothing more.

-- AlterTable: the status a legacy row had before this migration, kept for recovery.
ALTER TABLE "carrier_accounts" ADD COLUMN IF NOT EXISTS "legacy_status" VARCHAR(32);

-- Backfill: a row without an environment predates A1 (no vault version, no test). Its lowercase or
-- unknown status proves nothing, so it becomes DRAFT once; a row already backfilled is skipped.
UPDATE "carrier_accounts"
SET "legacy_status" = "status", "status" = 'DRAFT'
WHERE "environment" IS NULL AND "legacy_status" IS NULL;

-- CreateIndex before DropIndex, so uniqueness never lapses. Existing rows already satisfy the new
-- key because (merchant_id, label) is stricter; if they ever did not, this fails instead of merging.
CREATE UNIQUE INDEX IF NOT EXISTS "carrier_accounts_merchant_id_carrier_code_label_key"
  ON "carrier_accounts"("merchant_id", "carrier_code", "label");

-- DropIndex: the same alias may now name accounts of different carriers (DBML key).
DROP INDEX IF EXISTS "carrier_accounts_merchant_id_label_key";
