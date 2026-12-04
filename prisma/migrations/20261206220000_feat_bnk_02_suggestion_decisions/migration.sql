-- FEAT-BNK-02 Slice A2 (D14): a confirmed suggestion is a link of kind SUGGESTED next to FEAT-BNK-01's
-- EXACT_REFERENCE, so both link CHECKs accept the two kinds. Other value rules are unchanged.
ALTER TABLE "bank_reference_matches" DROP CONSTRAINT "bank_reference_matches_values_check";
ALTER TABLE "bank_reference_matches" ADD CONSTRAINT "bank_reference_matches_values_check" CHECK (
  "match_kind" IN ('EXACT_REFERENCE', 'SUGGESTED')
  AND "transaction_id" <> ''
  AND "batch_ref" <> ''
);

ALTER TABLE "bank_reference_unlinks" DROP CONSTRAINT "bank_reference_unlinks_values_check";
ALTER TABLE "bank_reference_unlinks" ADD CONSTRAINT "bank_reference_unlinks_values_check" CHECK (
  "match_kind" IN ('EXACT_REFERENCE', 'SUGGESTED')
  AND "transaction_id" <> ''
  AND "batch_ref" <> ''
  AND "reason_code" IN ('WRONG_BATCH', 'WRONG_REFERENCE', 'DUPLICATE', 'OTHER')
  AND btrim("note") <> ''
);

-- FEAT-BNK-02 Slice A2 (D15): a rejected suggestion, one per (shop, bank line, account, batch).
-- Additive only.
-- CreateTable
CREATE TABLE "bank_match_suggestion_rejections" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "carrier_statement_import_id" UUID NOT NULL,
    "batch_ref" VARCHAR(64) NOT NULL,
    "reason_code" VARCHAR(32) NOT NULL,
    "rejected_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_match_suggestion_rejections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bank_match_suggestion_rejections_candidate_key" ON "bank_match_suggestion_rejections"("merchant_id", "bank_line_id", "carrier_account_id", "batch_ref");

-- AddForeignKey
ALTER TABLE "bank_match_suggestion_rejections" ADD CONSTRAINT "bank_match_suggestion_rejections_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_match_suggestion_rejections" ADD CONSTRAINT "bank_match_suggestion_rejections_bank_line_id_merchant_id_fkey" FOREIGN KEY ("bank_line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_match_suggestion_rejections" ADD CONSTRAINT "bank_match_suggestion_rejections_account_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_match_suggestion_rejections" ADD CONSTRAINT "bank_match_suggestion_rejections_statement_fkey" FOREIGN KEY ("carrier_statement_import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- D11: a listed reason code and the link's own value rules.
ALTER TABLE "bank_match_suggestion_rejections" ADD CONSTRAINT "bank_match_suggestion_rejections_values_check" CHECK (
  "batch_ref" <> ''
  AND "reason_code" IN ('WRONG_BATCH', 'WRONG_PAYER', 'NOT_A_SETTLEMENT', 'OTHER')
);
