-- FEAT-IMP-03 Slice A2: staged source-order file revisions. Each row keeps its row number, raw
-- template cells and their hash (lineage); money is integer VND (BIGINT). Nothing is promoted yet.
-- CreateTable
CREATE TABLE "source_order_imports" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "file_sha256" CHAR(64) NOT NULL,
    "storage_path" VARCHAR(512) NOT NULL,
    "mapping_version" INTEGER NOT NULL,
    "normalization_version" INTEGER NOT NULL,
    "row_count" INTEGER NOT NULL,
    "valid_row_count" INTEGER NOT NULL,
    "warning_row_count" INTEGER NOT NULL,
    "error_row_count" INTEGER NOT NULL,
    "expected_cod_total_vnd" BIGINT NOT NULL,
    "profile" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "source_order_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_order_import_rows" (
    "id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "raw_payload" JSONB NOT NULL,
    "raw_sha256" CHAR(64) NOT NULL,
    "source_order_id" VARCHAR(128),
    "expected_cod_vnd" BIGINT,
    "carrier_code" VARCHAR(32),
    "waybill" VARCHAR(64),
    "delivery_status" VARCHAR(32),
    "canonical" JSONB NOT NULL,
    "issues" JSONB,

    CONSTRAINT "source_order_import_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "source_order_imports_id_merchant_id_key" ON "source_order_imports"("id", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "source_order_imports_merchant_id_revision_key" ON "source_order_imports"("merchant_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "source_order_imports_merchant_id_file_sha256_key" ON "source_order_imports"("merchant_id", "file_sha256");

-- CreateIndex
CREATE INDEX "source_order_import_rows_merchant_id_source_order_id_idx" ON "source_order_import_rows"("merchant_id", "source_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "source_order_import_rows_import_id_row_number_key" ON "source_order_import_rows"("import_id", "row_number");

-- AddForeignKey
ALTER TABLE "source_order_imports" ADD CONSTRAINT "source_order_imports_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_order_import_rows" ADD CONSTRAINT "source_order_import_rows_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "source_order_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed vocabularies, whole-VND amounts, lineage hashes and consistent counts (FEAT-IMP-03 D9, D10).
ALTER TABLE "source_order_imports"
    ADD CONSTRAINT "source_order_imports_status_check" CHECK ("status" IN ('STAGED', 'BLOCKED')),
    ADD CONSTRAINT "source_order_imports_sha256_check" CHECK ("file_sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "source_order_imports_text_check" CHECK ("file_name" <> '' AND "storage_path" <> ''),
    ADD CONSTRAINT "source_order_imports_counts_check" CHECK (
        "revision" >= 1 AND "file_size_bytes" > 0 AND "mapping_version" >= 1
        AND "normalization_version" >= 1 AND "row_count" >= 1 AND "valid_row_count" >= 0
        AND "warning_row_count" >= 0 AND "error_row_count" >= 0
        AND "valid_row_count" + "warning_row_count" + "error_row_count" = "row_count"
        AND "expected_cod_total_vnd" >= 0
    ),
    ADD CONSTRAINT "source_order_imports_blocked_check" CHECK (("status" = 'BLOCKED') = ("error_row_count" > 0));

ALTER TABLE "source_order_import_rows"
    ADD CONSTRAINT "source_order_import_rows_status_check" CHECK ("status" IN ('VALID', 'WARNING', 'ERROR')),
    ADD CONSTRAINT "source_order_import_rows_sha256_check" CHECK ("raw_sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "source_order_import_rows_row_check" CHECK ("row_number" >= 1),
    ADD CONSTRAINT "source_order_import_rows_text_check" CHECK (
        "source_order_id" <> '' AND "carrier_code" <> '' AND "waybill" <> '' AND "delivery_status" <> ''
    ),
    ADD CONSTRAINT "source_order_import_rows_amount_check" CHECK (
        "expected_cod_vnd" >= 0 AND "expected_cod_vnd" <= 9999999999
    ),
    -- A row that is not an ERROR carries both required canonical values (D4).
    ADD CONSTRAINT "source_order_import_rows_complete_check" CHECK (
        "status" = 'ERROR' OR ("source_order_id" IS NOT NULL AND "expected_cod_vnd" IS NOT NULL)
    ),
    ADD CONSTRAINT "source_order_import_rows_issues_check" CHECK (("status" = 'VALID') = ("issues" IS NULL));
