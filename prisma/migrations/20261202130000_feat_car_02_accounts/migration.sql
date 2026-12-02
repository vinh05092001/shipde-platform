-- FEAT-CAR-02 A1: carrier account connection with vault versions and durable verification requests.
-- Additive only. Existing accounts have no environment and stay outside the connected-account list.
-- AlterTable
ALTER TABLE "carrier_accounts" ADD COLUMN     "environment" VARCHAR(16),
ADD COLUMN     "external_account_ref" VARCHAR(32),
ADD COLUMN     "permission_profile" VARCHAR(16),
ADD COLUMN     "warehouse_id" UUID;

-- CreateTable
CREATE TABLE "carrier_credential_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_credential_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_test_requests" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "key_hash" CHAR(64) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_test_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carrier_credential_versions_merchant_id_account_id_version_key" ON "carrier_credential_versions"("merchant_id", "account_id", "version");

-- CreateIndex
CREATE INDEX "carrier_test_requests_status_created_at_idx" ON "carrier_test_requests"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_test_requests_merchant_id_key_hash_key" ON "carrier_test_requests"("merchant_id", "key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_accounts_merchant_id_id_key" ON "carrier_accounts"("merchant_id", "id");

-- AddForeignKey
ALTER TABLE "carrier_accounts" ADD CONSTRAINT "carrier_accounts_warehouse_id_merchant_id_fkey" FOREIGN KEY ("warehouse_id", "merchant_id") REFERENCES "warehouses"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_credential_versions" ADD CONSTRAINT "carrier_credential_versions_merchant_id_account_id_fkey" FOREIGN KEY ("merchant_id", "account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_test_requests" ADD CONSTRAINT "carrier_test_requests_merchant_id_account_id_version_fkey" FOREIGN KEY ("merchant_id", "account_id", "version") REFERENCES "carrier_credential_versions"("merchant_id", "account_id", "version") ON DELETE CASCADE ON UPDATE CASCADE;

-- Explicit sandbox/production and requested profile values only (FEAT-CAR-02 D4, D7).
ALTER TABLE "carrier_accounts" ADD CONSTRAINT "carrier_accounts_environment_check"
  CHECK ("environment" IS NULL OR "environment" IN ('sandbox', 'production'));
ALTER TABLE "carrier_accounts" ADD CONSTRAINT "carrier_accounts_permission_profile_check"
  CHECK ("permission_profile" IS NULL OR "permission_profile" IN ('OBSERVE', 'ACTION'));
