-- FEAT-SET-02 A1: versioned minimum remittance threshold per carrier account. Additive only.
-- CreateTable
CREATE TABLE "settlement_threshold_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "minimum_remittance_vnd" BIGINT NOT NULL,
    "source_reference" VARCHAR(512) NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_threshold_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "settlement_threshold_versions_merchant_id_carrier_account_i_key" ON "settlement_threshold_versions"("merchant_id", "carrier_account_id", "version");

-- AddForeignKey
ALTER TABLE "settlement_threshold_versions" ADD CONSTRAINT "settlement_threshold_versions_merchant_id_carrier_account__fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed values (FEAT-SET-02 D3). A1 writes DRAFT only; later slices add review states. The amount
-- bound keeps every stored value exact as a JavaScript number.
ALTER TABLE "settlement_threshold_versions" ADD CONSTRAINT "settlement_threshold_versions_values_check" CHECK (
  "status" IN ('DRAFT')
  AND "version" >= 1
  AND "minimum_remittance_vnd" BETWEEN 0 AND 1000000000000
  AND "source_reference" ~ '[^[:space:]]'
);
