-- FEAT-AUD-04 Slice A1: one weight check result per line of a staged carrier statement. Weights are
-- integer grams; the shipment id and declared weight are snapshots, so a result never changes. No
-- money column: the fee check prices a line at the carrier weight on its own (BR-AUD-04).
-- CreateTable
CREATE TABLE "weight_findings" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "waybill" VARCHAR(64) NOT NULL,
    "shipment_id" UUID,
    "outcome" VARCHAR(16) NOT NULL,
    "carrier_weight_g" INTEGER,
    "declared_weight_g" INTEGER,
    "excess_weight_g" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "weight_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "weight_findings_import_id_row_number_key" ON "weight_findings"("import_id", "row_number");

-- CreateIndex
CREATE INDEX "weight_findings_merchant_id_outcome_idx" ON "weight_findings"("merchant_id", "outcome");

-- AddForeignKey
ALTER TABLE "weight_findings" ADD CONSTRAINT "weight_findings_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weight_findings" ADD CONSTRAINT "weight_findings_import_id_row_number_fkey" FOREIGN KEY ("import_id", "row_number") REFERENCES "carrier_statement_import_lines"("import_id", "row_number") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed outcome vocabulary and the arithmetic of each outcome (FEAT-AUD-04 D3, D4).
ALTER TABLE "weight_findings"
    ADD CONSTRAINT "weight_findings_outcome_check" CHECK (
        "outcome" IN ('WITHIN_DECLARED', 'WEIGHT_SUSPECTED', 'NO_SHIPMENT', 'UNVERIFIABLE')
    ),
    ADD CONSTRAINT "weight_findings_text_check" CHECK ("waybill" <> '' AND "row_number" >= 1),
    ADD CONSTRAINT "weight_findings_weights_check" CHECK (
        "carrier_weight_g" >= 0 AND "declared_weight_g" >= 1
    ),
    ADD CONSTRAINT "weight_findings_shipment_check" CHECK (
        ("outcome" = 'NO_SHIPMENT') = ("shipment_id" IS NULL)
        AND ("outcome" <> 'NO_SHIPMENT' OR "declared_weight_g" IS NULL)
    ),
    ADD CONSTRAINT "weight_findings_compared_check" CHECK (
        CASE
            WHEN "outcome" IN ('WITHIN_DECLARED', 'WEIGHT_SUSPECTED') THEN
                "carrier_weight_g" IS NOT NULL
                AND "declared_weight_g" IS NOT NULL
                AND "excess_weight_g" IS NOT NULL
                AND "excess_weight_g" = "carrier_weight_g" - "declared_weight_g"
                AND ("excess_weight_g" > 0) = ("outcome" = 'WEIGHT_SUSPECTED')
            WHEN "outcome" = 'UNVERIFIABLE' THEN
                "excess_weight_g" IS NULL
                AND ("carrier_weight_g" IS NULL OR "declared_weight_g" IS NULL)
            ELSE
                "excess_weight_g" IS NULL
        END
    );
