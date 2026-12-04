-- FEAT-MAT-01 Slice A2: one primary exact waybill match result per line of a staged carrier statement.
-- The shipment id is a snapshot (no foreign key), so a stored result never changes. The rule and
-- reason vocabularies already admit FEAT-MAT-02's secondary rule, which needs no migration (D9).
-- CreateTable
CREATE TABLE "waybill_match_results" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "waybill" VARCHAR(64) NOT NULL,
    "normalization_version" INTEGER NOT NULL,
    "rule" VARCHAR(16) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "reason" VARCHAR(24),
    "shipment_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waybill_match_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "waybill_match_results_import_id_row_number_key" ON "waybill_match_results"("import_id", "row_number");

-- CreateIndex
CREATE INDEX "waybill_match_results_merchant_id_status_idx" ON "waybill_match_results"("merchant_id", "status");

-- CreateIndex
CREATE INDEX "waybill_match_results_merchant_id_shipment_id_idx" ON "waybill_match_results"("merchant_id", "shipment_id");

-- AddForeignKey
ALTER TABLE "waybill_match_results" ADD CONSTRAINT "waybill_match_results_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waybill_match_results" ADD CONSTRAINT "waybill_match_results_import_id_row_number_fkey" FOREIGN KEY ("import_id", "row_number") REFERENCES "carrier_statement_import_lines"("import_id", "row_number") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed vocabularies; the shipment and the reason follow the status (FEAT-MAT-01 D9).
ALTER TABLE "waybill_match_results"
    ADD CONSTRAINT "waybill_match_results_text_check" CHECK (
        "waybill" <> '' AND "row_number" >= 1 AND "normalization_version" >= 1
    ),
    ADD CONSTRAINT "waybill_match_results_rule_check" CHECK (
        "rule" IN ('PRIMARY_EXACT', 'SECONDARY_EXACT')
    ),
    ADD CONSTRAINT "waybill_match_results_status_check" CHECK (
        "status" IN ('MATCHED', 'NO_MATCH', 'AMBIGUOUS')
    ),
    -- COALESCE: a NULL reason compared with a value is NULL, which a CHECK would let through.
    ADD CONSTRAINT "waybill_match_results_outcome_check" CHECK (
        COALESCE(CASE "status"
            WHEN 'MATCHED' THEN "shipment_id" IS NOT NULL AND "reason" IS NULL
            WHEN 'AMBIGUOUS' THEN "shipment_id" IS NULL AND "reason" = 'AMBIGUOUS_CANDIDATES'
            ELSE "shipment_id" IS NULL AND "reason" IN ('NO_CANDIDATE', 'NO_SOURCE_ORDER_ID')
        END, FALSE)
    );

-- D12: bulk matching seeks the normalized waybill of one shop's carrier account. The expression is
-- normalization v1 (the String.prototype.trim set, ASCII upper case under the C collation) and must
-- stay textually identical to NORMALIZED_TRACKING_SQL in statement-match-rules.ts.
CREATE INDEX "shipments_merchant_account_normalized_waybill_idx"
  ON "shipments" ("merchant_id", "carrier_account_id", (upper(btrim(tracking_code, E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF') COLLATE "C")));
