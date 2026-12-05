-- FEAT-IMP-05 A3: promote a STAGED bank statement import into bank transactions (D18-D23).
-- Additive only: two tables, tenant-bound composite foreign keys and CHECK constraints.
-- CreateTable
CREATE TABLE "bank_statement_promotions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "raw_source_file_id" UUID,
    "transaction_count" INTEGER NOT NULL,
    "credit_transaction_count" INTEGER NOT NULL,
    "debit_transaction_count" INTEGER NOT NULL,
    "duplicate_line_count" INTEGER NOT NULL,
    "promoted_by" UUID NOT NULL,
    "promoted_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "bank_statement_promotions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_transactions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "transaction_id" VARCHAR(128) NOT NULL,
    "posted_at" TIMESTAMPTZ NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "direction" VARCHAR(8) NOT NULL,
    "transfer_reference" VARCHAR(140),
    "counterparty_name_masked" VARCHAR(1024),
    "canonical_sha256" CHAR(64) NOT NULL,
    "import_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "promoted_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "bank_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_promotions_import_id_merchant_id_key" ON "bank_statement_promotions"("import_id", "merchant_id");

-- CreateIndex
CREATE INDEX "bank_transactions_import_id_row_number_idx" ON "bank_transactions"("import_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "bank_transactions_merchant_id_transaction_id_key" ON "bank_transactions"("merchant_id", "transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_transactions_line_id_merchant_id_key" ON "bank_transactions"("line_id", "merchant_id");

-- AddForeignKey
ALTER TABLE "bank_statement_promotions" ADD CONSTRAINT "bank_statement_promotions_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "bank_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_statement_promotions" ADD CONSTRAINT "bank_statement_promotions_merchant_id_raw_source_file_id_fkey" FOREIGN KEY ("merchant_id", "raw_source_file_id") REFERENCES "raw_source_files"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "bank_statement_promotions"("import_id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_line_id_merchant_id_fkey" FOREIGN KEY ("line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- D21: counts are whole and consistent; the transactions are the inbound plus the outbound ones.
ALTER TABLE "bank_statement_promotions" ADD CONSTRAINT "bank_statement_promotions_counts_check" CHECK (
  "credit_transaction_count" >= 0
  AND "debit_transaction_count" >= 0
  AND "duplicate_line_count" >= 0
  AND "transaction_count" = "credit_transaction_count" + "debit_transaction_count"
);

-- D19: a complete canonical transaction in integer VND; a masked name only on an inbound one.
ALTER TABLE "bank_transactions"
    ADD CONSTRAINT "bank_transactions_direction_check" CHECK ("direction" IN ('CREDIT', 'DEBIT')),
    ADD CONSTRAINT "bank_transactions_amount_check" CHECK ("amount_vnd" BETWEEN 1 AND 999999999999),
    ADD CONSTRAINT "bank_transactions_text_check" CHECK ("transaction_id" <> ''),
    ADD CONSTRAINT "bank_transactions_sha256_check" CHECK ("canonical_sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "bank_transactions_row_check" CHECK ("row_number" >= 1),
    ADD CONSTRAINT "bank_transactions_counterparty_check" CHECK (
      "counterparty_name_masked" IS NULL OR "direction" = 'CREDIT'
    );
