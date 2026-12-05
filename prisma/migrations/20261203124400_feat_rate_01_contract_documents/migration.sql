-- FEAT-RATE-01 A1: private carrier contract documents. Additive only; no existing row changes.
-- CreateTable
CREATE TABLE "rate_contract_documents" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "version" VARCHAR(32) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "file_name" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(64) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "checksum_sha256" CHAR(64) NOT NULL,
    "storage_bucket" VARCHAR(128) NOT NULL,
    "storage_key" VARCHAR(512) NOT NULL,
    "scan_status" VARCHAR(32) NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_contract_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rate_contract_documents_merchant_id_created_at_idx" ON "rate_contract_documents"("merchant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "rate_contract_documents_merchant_id_idempotency_key_key" ON "rate_contract_documents"("merchant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "rate_contract_documents_merchant_id_carrier_account_id_vers_key" ON "rate_contract_documents"("merchant_id", "carrier_account_id", "version");

-- AddForeignKey
ALTER TABLE "rate_contract_documents" ADD CONSTRAINT "rate_contract_documents_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
