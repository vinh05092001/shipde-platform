-- FEAT-BNK-03 Slice A2 (D13): a reversed allocation is kept here, every field copied and keyed by
-- the link id, while the live row is deleted from bank_allocations in the same transaction.
-- Additive only.
-- CreateTable
CREATE TABLE "bank_allocation_reversals" (
    "allocation_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "batch_ref" VARCHAR(64) NOT NULL,
    "carrier_statement_import_id" UUID NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "allocated_by" UUID NOT NULL,
    "allocated_at" TIMESTAMPTZ NOT NULL,
    "reversed_by" UUID NOT NULL,
    "reason_code" VARCHAR(32) NOT NULL,
    "note" VARCHAR(500) NOT NULL,
    "reversed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_allocation_reversals_pkey" PRIMARY KEY ("allocation_id")
);

-- CreateIndex
CREATE INDEX "bank_allocation_reversals_merchant_id_bank_line_id_idx" ON "bank_allocation_reversals"("merchant_id", "bank_line_id");

-- CreateIndex
CREATE INDEX "bank_allocation_reversals_merchant_id_carrier_account_id_batc_idx" ON "bank_allocation_reversals"("merchant_id", "carrier_account_id", "batch_ref");

-- AddForeignKey
ALTER TABLE "bank_allocation_reversals" ADD CONSTRAINT "bank_allocation_reversals_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_allocation_reversals" ADD CONSTRAINT "bank_allocation_reversals_bank_line_id_merchant_id_fkey" FOREIGN KEY ("bank_line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_allocation_reversals" ADD CONSTRAINT "bank_allocation_reversals_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_allocation_reversals" ADD CONSTRAINT "bank_allocation_reversals_carrier_statement_import_id_merc_fkey" FOREIGN KEY ("carrier_statement_import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- FEAT-BNK-03 D15: a positive whole-VND amount, a listed reason code and a non-blank note.
ALTER TABLE "bank_allocation_reversals" ADD CONSTRAINT "bank_allocation_reversals_values_check" CHECK (
  "amount_vnd" >= 1
  AND "reason_code" IN ('WRONG_BATCH', 'WRONG_AMOUNT', 'WRONG_LINE', 'DUPLICATE', 'OTHER')
  AND btrim("note") <> ''
);
