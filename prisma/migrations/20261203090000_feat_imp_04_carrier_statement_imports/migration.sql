-- FEAT-IMP-04 Slice A1: staged carrier statement imports. Each line keeps its raw payload, hash and row
-- number (lineage); money is integer VND (BIGINT). Nothing here is promoted to settlement data yet.
-- CreateTable
CREATE TABLE "carrier_statement_imports" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "file_sha256" CHAR(64) NOT NULL,
    "storage_path" VARCHAR(512) NOT NULL,
    "mapping_version" INTEGER NOT NULL,
    "normalization_version" INTEGER NOT NULL,
    "line_count" INTEGER NOT NULL,
    "error_line_count" INTEGER NOT NULL,
    "warning_line_count" INTEGER NOT NULL,
    "batches" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_statement_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_statement_import_lines" (
    "id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "raw_payload" JSONB NOT NULL,
    "raw_sha256" CHAR(64) NOT NULL,
    "waybill" VARCHAR(64),
    "source_order_id" VARCHAR(128),
    "batch_ref" VARCHAR(64),
    "reported_on" DATE,
    "cod_vnd" BIGINT,
    "fee_base_vnd" BIGINT,
    "fee_surcharge_vnd" BIGINT,
    "fee_cod_vnd" BIGINT,
    "fee_insurance_vnd" BIGINT,
    "fee_return_vnd" BIGINT,
    "fee_vat_vnd" BIGINT,
    "fee_total_vnd" BIGINT,
    "charged_weight_g" INTEGER,
    "issues" JSONB,

    CONSTRAINT "carrier_statement_import_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carrier_statement_imports_id_merchant_id_key" ON "carrier_statement_imports"("id", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_statement_imports_merchant_id_carrier_account_id_re_key" ON "carrier_statement_imports"("merchant_id", "carrier_account_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_statement_imports_merchant_id_carrier_account_id_fi_key" ON "carrier_statement_imports"("merchant_id", "carrier_account_id", "file_sha256");

-- CreateIndex
CREATE INDEX "carrier_statement_import_lines_merchant_id_waybill_idx" ON "carrier_statement_import_lines"("merchant_id", "waybill");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_statement_import_lines_import_id_row_number_key" ON "carrier_statement_import_lines"("import_id", "row_number");

-- AddForeignKey
ALTER TABLE "carrier_statement_imports" ADD CONSTRAINT "carrier_statement_imports_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_statement_imports" ADD CONSTRAINT "carrier_statement_imports_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_statement_import_lines" ADD CONSTRAINT "carrier_statement_import_lines_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed vocabularies, non-negative amounts and the lineage hashes (FEAT-IMP-04 D9).
ALTER TABLE "carrier_statement_imports"
    ADD CONSTRAINT "carrier_statement_imports_status_check" CHECK ("status" IN ('STAGED', 'BLOCKED')),
    ADD CONSTRAINT "carrier_statement_imports_sha256_check" CHECK ("file_sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "carrier_statement_imports_text_check" CHECK ("file_name" <> '' AND "storage_path" <> ''),
    ADD CONSTRAINT "carrier_statement_imports_counts_check" CHECK (
        "revision" >= 1 AND "file_size_bytes" > 0 AND "mapping_version" >= 1
        AND "normalization_version" >= 1 AND "line_count" >= 1 AND "error_line_count" >= 0
        AND "warning_line_count" >= 0 AND "error_line_count" + "warning_line_count" <= "line_count"
    ),
    ADD CONSTRAINT "carrier_statement_imports_batches_check" CHECK (jsonb_typeof("batches") = 'array'),
    ADD CONSTRAINT "carrier_statement_imports_blocked_check" CHECK ("status" = 'BLOCKED' OR "error_line_count" = 0);

ALTER TABLE "carrier_statement_import_lines"
    ADD CONSTRAINT "carrier_statement_import_lines_status_check" CHECK ("status" IN ('VALID', 'WARNING', 'ERROR')),
    ADD CONSTRAINT "carrier_statement_import_lines_sha256_check" CHECK ("raw_sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "carrier_statement_import_lines_row_check" CHECK ("row_number" >= 1),
    ADD CONSTRAINT "carrier_statement_import_lines_text_check" CHECK (
        "waybill" <> '' AND "batch_ref" <> '' AND "source_order_id" <> ''
    ),
    ADD CONSTRAINT "carrier_statement_import_lines_amounts_check" CHECK (
        "cod_vnd" >= 0 AND "fee_base_vnd" >= 0 AND "fee_surcharge_vnd" >= 0 AND "fee_cod_vnd" >= 0
        AND "fee_insurance_vnd" >= 0 AND "fee_return_vnd" >= 0 AND "fee_vat_vnd" >= 0
        AND "fee_total_vnd" >= 0 AND "charged_weight_g" >= 0
    ),
    -- A line that is not an ERROR carries every key and amount; only the weight may be missing.
    ADD CONSTRAINT "carrier_statement_import_lines_complete_check" CHECK (
        "status" = 'ERROR' OR (
            "waybill" IS NOT NULL AND "batch_ref" IS NOT NULL AND "reported_on" IS NOT NULL
            AND "cod_vnd" IS NOT NULL AND "fee_base_vnd" IS NOT NULL AND "fee_surcharge_vnd" IS NOT NULL
            AND "fee_cod_vnd" IS NOT NULL AND "fee_insurance_vnd" IS NOT NULL
            AND "fee_return_vnd" IS NOT NULL AND "fee_vat_vnd" IS NOT NULL AND "fee_total_vnd" IS NOT NULL
            AND "fee_total_vnd" = "fee_base_vnd" + "fee_surcharge_vnd" + "fee_cod_vnd"
                + "fee_insurance_vnd" + "fee_return_vnd" + "fee_vat_vnd"
        )
    ),
    ADD CONSTRAINT "carrier_statement_import_lines_issues_check" CHECK (
        ("status" = 'VALID') = ("issues" IS NULL)
    );
