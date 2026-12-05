-- FEAT-BNK-01 Slice A2 (D14): an unlinked exact-reference link is kept here, every field copied and
-- keyed by the link id, while the live row is deleted from bank_reference_matches in the same
-- transaction. The run reads it so an unlinked transaction is never linked again (D15).
-- Additive only.
-- CreateTable
CREATE TABLE "bank_reference_unlinks" (
    "match_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "transaction_id" VARCHAR(128) NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "carrier_statement_import_id" UUID NOT NULL,
    "batch_ref" VARCHAR(64) NOT NULL,
    "match_kind" VARCHAR(24) NOT NULL,
    "matched_by" UUID NOT NULL,
    "matched_at" TIMESTAMPTZ NOT NULL,
    "unlinked_by" UUID NOT NULL,
    "reason_code" VARCHAR(32) NOT NULL,
    "note" VARCHAR(500) NOT NULL,
    "unlinked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reference_unlinks_pkey" PRIMARY KEY ("match_id")
);

-- CreateIndex
CREATE INDEX "bank_reference_unlinks_merchant_id_transaction_id_idx" ON "bank_reference_unlinks"("merchant_id", "transaction_id");

-- AddForeignKey
ALTER TABLE "bank_reference_unlinks" ADD CONSTRAINT "bank_reference_unlinks_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reference_unlinks" ADD CONSTRAINT "bank_reference_unlinks_bank_line_id_merchant_id_fkey" FOREIGN KEY ("bank_line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reference_unlinks" ADD CONSTRAINT "bank_reference_unlinks_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_reference_unlinks" ADD CONSTRAINT "bank_reference_unlinks_carrier_statement_import_id_merchan_fkey" FOREIGN KEY ("carrier_statement_import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- FEAT-BNK-01 D16: a listed reason code, a non-blank note and the A1 link's own value rules.
ALTER TABLE "bank_reference_unlinks" ADD CONSTRAINT "bank_reference_unlinks_values_check" CHECK (
  "match_kind" IN ('EXACT_REFERENCE')
  AND "transaction_id" <> ''
  AND "batch_ref" <> ''
  AND "reason_code" IN ('WRONG_BATCH', 'WRONG_REFERENCE', 'DUPLICATE', 'OTHER')
  AND btrim("note") <> ''
);
