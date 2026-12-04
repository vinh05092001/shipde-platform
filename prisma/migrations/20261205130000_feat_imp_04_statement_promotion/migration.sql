-- FEAT-IMP-04 A3: promote a STAGED carrier statement import into settlement batches and lines
-- (D22-D28). Additive only: two tables, one nullable column and tenant-bound unique keys for the
-- composite foreign keys.
-- AlterTable
ALTER TABLE "settlement_batches" ADD COLUMN     "source_import_id" UUID;

-- CreateTable
CREATE TABLE "settlement_lines" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "settlement_batch_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "waybill" VARCHAR(64) NOT NULL,
    "cod_vnd" BIGINT NOT NULL,
    "fee_total_vnd" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_statement_promotions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "raw_source_file_id" UUID,
    "result" JSONB NOT NULL,
    "promoted_by" UUID NOT NULL,
    "promoted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_statement_promotions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "settlement_lines_merchant_id_settlement_batch_id_idx" ON "settlement_lines"("merchant_id", "settlement_batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_lines_import_id_row_number_key" ON "settlement_lines"("import_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_statement_promotions_import_id_key" ON "carrier_statement_promotions"("import_id");

-- CreateIndex
CREATE INDEX "carrier_statement_promotions_merchant_id_period_id_idx" ON "carrier_statement_promotions"("merchant_id", "period_id");

-- CreateIndex
CREATE UNIQUE INDEX "raw_source_files_merchant_id_id_key" ON "raw_source_files"("merchant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_statement_import_lines_import_id_row_number_merchan_key" ON "carrier_statement_import_lines"("import_id", "row_number", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_batches_merchant_id_id_key" ON "settlement_batches"("merchant_id", "id");

-- AddForeignKey
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_source_import_id_merchant_id_fkey" FOREIGN KEY ("source_import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_merchant_id_settlement_batch_id_fkey" FOREIGN KEY ("merchant_id", "settlement_batch_id") REFERENCES "settlement_batches"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_import_id_row_number_merchant_id_fkey" FOREIGN KEY ("import_id", "row_number", "merchant_id") REFERENCES "carrier_statement_import_lines"("import_id", "row_number", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_statement_promotions" ADD CONSTRAINT "carrier_statement_promotions_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_statement_promotions" ADD CONSTRAINT "carrier_statement_promotions_merchant_id_period_id_fkey" FOREIGN KEY ("merchant_id", "period_id") REFERENCES "audit_periods"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_statement_promotions" ADD CONSTRAINT "carrier_statement_promotions_merchant_id_raw_source_file_i_fkey" FOREIGN KEY ("merchant_id", "raw_source_file_id") REFERENCES "raw_source_files"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- D24: integer VND in the exact JSON range; lineage keys are complete.
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_values_check" CHECK (
  "waybill" <> ''
  AND "row_number" >= 1
  AND "cod_vnd" BETWEEN 0 AND 9007199254740991
  AND "fee_total_vnd" BETWEEN 0 AND 9007199254740991
);

-- D26: the stored result a replay returns is a JSON object.
ALTER TABLE "carrier_statement_promotions" ADD CONSTRAINT "carrier_statement_promotions_result_check" CHECK (
  jsonb_typeof("result") = 'object'
);
