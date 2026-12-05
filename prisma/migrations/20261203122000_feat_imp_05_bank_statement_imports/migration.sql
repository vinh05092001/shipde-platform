-- FEAT-IMP-05 Slice A1: staged bank statement imports. Each line keeps its row number, redacted raw
-- payload and hash (lineage); money is integer VND (BIGINT). Nothing here is promoted yet.
-- CreateTable
CREATE TABLE "bank_statement_imports" (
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
    "line_count" INTEGER NOT NULL,
    "error_line_count" INTEGER NOT NULL,
    "warning_line_count" INTEGER NOT NULL,
    "duplicate_line_count" INTEGER NOT NULL,
    "candidate_line_count" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statement_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_import_lines" (
    "id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "raw_payload" JSONB NOT NULL,
    "raw_sha256" CHAR(64) NOT NULL,
    "transaction_id" VARCHAR(128),
    "posted_at" TIMESTAMPTZ,
    "amount_vnd" BIGINT,
    "direction" VARCHAR(8),
    "transfer_reference" VARCHAR(140),
    "counterparty_name_masked" VARCHAR(1024),
    "canonical_sha256" CHAR(64),
    "is_duplicate" BOOLEAN NOT NULL,
    "issues" JSONB,

    CONSTRAINT "bank_statement_import_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_imports_id_merchant_id_key" ON "bank_statement_imports"("id", "merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_imports_merchant_id_revision_key" ON "bank_statement_imports"("merchant_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_imports_merchant_id_file_sha256_key" ON "bank_statement_imports"("merchant_id", "file_sha256");

-- CreateIndex
CREATE INDEX "bank_statement_import_lines_merchant_id_transaction_id_idx" ON "bank_statement_import_lines"("merchant_id", "transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_import_lines_import_id_row_number_key" ON "bank_statement_import_lines"("import_id", "row_number");

-- AddForeignKey
ALTER TABLE "bank_statement_imports" ADD CONSTRAINT "bank_statement_imports_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_import_lines" ADD CONSTRAINT "bank_statement_import_lines_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "bank_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed vocabularies, positive amounts, lineage hashes and complete keys (FEAT-IMP-05 D9).
ALTER TABLE "bank_statement_imports"
    ADD CONSTRAINT "bank_statement_imports_status_check" CHECK ("status" IN ('STAGED', 'BLOCKED')),
    ADD CONSTRAINT "bank_statement_imports_sha256_check" CHECK ("file_sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "bank_statement_imports_text_check" CHECK ("file_name" <> '' AND "storage_path" <> ''),
    ADD CONSTRAINT "bank_statement_imports_counts_check" CHECK (
        "revision" >= 1 AND "file_size_bytes" > 0 AND "mapping_version" >= 1
        AND "normalization_version" >= 1 AND "line_count" >= 1 AND "error_line_count" >= 0
        AND "warning_line_count" >= 0 AND "error_line_count" + "warning_line_count" <= "line_count"
        AND "duplicate_line_count" >= 0 AND "duplicate_line_count" <= "warning_line_count"
        AND "candidate_line_count" >= 0
        AND "candidate_line_count" + "error_line_count" + "duplicate_line_count" <= "line_count"
    ),
    ADD CONSTRAINT "bank_statement_imports_blocked_check" CHECK (("status" = 'BLOCKED') = ("error_line_count" > 0));

ALTER TABLE "bank_statement_import_lines"
    ADD CONSTRAINT "bank_statement_import_lines_status_check" CHECK ("status" IN ('VALID', 'WARNING', 'ERROR')),
    ADD CONSTRAINT "bank_statement_import_lines_direction_check" CHECK ("direction" IN ('CREDIT', 'DEBIT')),
    ADD CONSTRAINT "bank_statement_import_lines_sha256_check" CHECK (
        "raw_sha256" ~ '^[0-9a-f]{64}$' AND "canonical_sha256" ~ '^[0-9a-f]{64}$'
    ),
    ADD CONSTRAINT "bank_statement_import_lines_row_check" CHECK ("row_number" >= 1),
    ADD CONSTRAINT "bank_statement_import_lines_text_check" CHECK (
        "transaction_id" <> '' AND "transfer_reference" <> '' AND "counterparty_name_masked" <> ''
    ),
    ADD CONSTRAINT "bank_statement_import_lines_amount_check" CHECK ("amount_vnd" >= 1),
    -- Only an inbound counterparty is kept, and only masked (D6).
    ADD CONSTRAINT "bank_statement_import_lines_counterparty_check" CHECK (
        "counterparty_name_masked" IS NULL OR "direction" = 'CREDIT'
    ),
    -- A line that is not an ERROR carries the whole canonical transaction.
    ADD CONSTRAINT "bank_statement_import_lines_complete_check" CHECK (
        "status" = 'ERROR' OR (
            "transaction_id" IS NOT NULL AND "posted_at" IS NOT NULL AND "amount_vnd" IS NOT NULL
            AND "direction" IS NOT NULL AND "canonical_sha256" IS NOT NULL
        )
    ),
    ADD CONSTRAINT "bank_statement_import_lines_duplicate_check" CHECK (NOT "is_duplicate" OR "status" = 'WARNING'),
    ADD CONSTRAINT "bank_statement_import_lines_issues_check" CHECK (("status" = 'VALID') = ("issues" IS NULL));
