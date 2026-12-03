-- FEAT-BNK-01 A1: exact-reference links from inbound bank transactions to carrier settlement batches.
-- Additive only. A link, not an allocation: amounts and confirmation are FEAT-BNK-03.
-- CreateTable
CREATE TABLE "bank_reference_matches" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "transaction_id" VARCHAR(128) NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "carrier_statement_import_id" UUID NOT NULL,
    "batch_ref" VARCHAR(64) NOT NULL,
    "match_kind" VARCHAR(24) NOT NULL,
    "matched_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reference_matches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bank_reference_matches_merchant_id_carrier_account_id_batch_idx" ON "bank_reference_matches"("merchant_id", "carrier_account_id", "batch_ref");

-- CreateIndex
CREATE UNIQUE INDEX "bank_reference_matches_bank_line_id_merchant_id_key" ON "bank_reference_matches"("bank_line_id", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_reference_matches_merchant_id_transaction_id_key" ON "bank_reference_matches"("merchant_id", "transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_import_lines_id_merchant_id_key" ON "bank_statement_import_lines"("id", "merchant_id");

-- AddForeignKey
ALTER TABLE "bank_reference_matches" ADD CONSTRAINT "bank_reference_matches_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reference_matches" ADD CONSTRAINT "bank_reference_matches_bank_line_id_merchant_id_fkey" FOREIGN KEY ("bank_line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reference_matches" ADD CONSTRAINT "bank_reference_matches_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reference_matches" ADD CONSTRAINT "bank_reference_matches_carrier_statement_import_id_merchan_fkey" FOREIGN KEY ("carrier_statement_import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- FEAT-BNK-01 D3/D5: A1 writes exact-reference links only (FEAT-BNK-02 adds its own kind); keys are
-- never empty and the reference keeps the carrier statement's batch reference format.
ALTER TABLE "bank_reference_matches" ADD CONSTRAINT "bank_reference_matches_values_check" CHECK (
  "match_kind" IN ('EXACT_REFERENCE')
  AND "transaction_id" <> ''
  AND "batch_ref" <> ''
);
