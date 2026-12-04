-- FEAT-BNK-03 Slice A1: confirmed many-to-many allocations of inbound bank lines (FEAT-IMP-05) to
-- carrier settlement batches (carrier account + batch reference of a STAGED FEAT-IMP-04 statement).
-- Additive only. Each link carries its own amount in integer VND (BR-BNK-02).
-- CreateTable
CREATE TABLE "bank_allocations" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "batch_ref" VARCHAR(64) NOT NULL,
    "carrier_statement_import_id" UUID NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "allocated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bank_allocations_merchant_id_carrier_account_id_batch_ref_idx" ON "bank_allocations"("merchant_id", "carrier_account_id", "batch_ref");

-- CreateIndex
CREATE UNIQUE INDEX "bank_allocations_merchant_id_bank_line_id_carrier_account_i_key" ON "bank_allocations"("merchant_id", "bank_line_id", "carrier_account_id", "batch_ref");

-- CreateIndex (FEAT-BNK-01 adds the same tenant-pair key; IF NOT EXISTS lets either land first)
CREATE UNIQUE INDEX IF NOT EXISTS "bank_statement_import_lines_id_merchant_id_key" ON "bank_statement_import_lines"("id", "merchant_id");

-- AddForeignKey
ALTER TABLE "bank_allocations" ADD CONSTRAINT "bank_allocations_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_allocations" ADD CONSTRAINT "bank_allocations_bank_line_id_merchant_id_fkey" FOREIGN KEY ("bank_line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_allocations" ADD CONSTRAINT "bank_allocations_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_allocations" ADD CONSTRAINT "bank_allocations_carrier_statement_import_id_merchant_id_fkey" FOREIGN KEY ("carrier_statement_import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- FEAT-BNK-03 D3/D4: a link has a positive whole-VND amount and the carrier statement's batch
-- reference format; over-allocation of either side is checked under row locks by the service.
ALTER TABLE "bank_allocations" ADD CONSTRAINT "bank_allocations_values_check" CHECK (
  "amount_vnd" >= 1
  AND "batch_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$'
);
