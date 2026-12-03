-- FEAT-AUD-02 Slice A1: one COD check result per line of a staged carrier statement. Money is
-- integer VND (BIGINT); the shipment id and status are snapshots, so a result never changes.
-- CreateTable
CREATE TABLE "cod_findings" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "waybill" VARCHAR(64) NOT NULL,
    "shipment_id" UUID,
    "shipment_status" VARCHAR(16),
    "outcome" VARCHAR(16) NOT NULL,
    "carrier_cod_vnd" BIGINT NOT NULL,
    "expected_cod_vnd" BIGINT,
    "difference_vnd" BIGINT,
    "suspected_amount_vnd" BIGINT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cod_findings_import_id_row_number_key" ON "cod_findings"("import_id", "row_number");

-- CreateIndex
CREATE INDEX "cod_findings_merchant_id_outcome_idx" ON "cod_findings"("merchant_id", "outcome");

-- AddForeignKey
ALTER TABLE "cod_findings" ADD CONSTRAINT "cod_findings_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_findings" ADD CONSTRAINT "cod_findings_import_id_row_number_fkey" FOREIGN KEY ("import_id", "row_number") REFERENCES "carrier_statement_import_lines"("import_id", "row_number") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed outcome vocabulary and the arithmetic of each outcome (FEAT-AUD-02 D3, D4). A NULL inside
-- `=` or sign() would make a CHECK pass, so each column a compared outcome needs is named NOT NULL.
-- Only a final status is compared (D2): DELIVERED expects the shipment COD, RETURNED and CANCELLED zero.
ALTER TABLE "cod_findings"
    ADD CONSTRAINT "cod_findings_outcome_check" CHECK (
        "outcome" IN ('MATCHED', 'COD_SHORT', 'COD_OVER', 'NO_SHIPMENT', 'UNVERIFIABLE')
    ),
    ADD CONSTRAINT "cod_findings_shipment_status_check" CHECK (
        "shipment_status" IN (
            'DRAFT', 'PICKING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNING',
            'RETURNED', 'CANCELLED', 'LOST', 'DAMAGED'
        )
    ),
    ADD CONSTRAINT "cod_findings_text_check" CHECK ("waybill" <> '' AND "row_number" >= 1),
    ADD CONSTRAINT "cod_findings_amounts_check" CHECK (
        "carrier_cod_vnd" >= 0 AND "expected_cod_vnd" >= 0 AND "suspected_amount_vnd" >= 0
    ),
    ADD CONSTRAINT "cod_findings_shipment_check" CHECK (
        ("outcome" = 'NO_SHIPMENT') = ("shipment_id" IS NULL)
        AND ("shipment_id" IS NULL) = ("shipment_status" IS NULL)
    ),
    ADD CONSTRAINT "cod_findings_compared_check" CHECK (
        CASE
            WHEN "outcome" IN ('MATCHED', 'COD_SHORT', 'COD_OVER') THEN
                "shipment_id" IS NOT NULL
                AND "shipment_status" IS NOT NULL
                AND "shipment_status" IN ('DELIVERED', 'RETURNED', 'CANCELLED')
                AND "expected_cod_vnd" IS NOT NULL
                AND ("shipment_status" = 'DELIVERED' OR "expected_cod_vnd" = 0)
                AND "difference_vnd" IS NOT NULL
                AND "difference_vnd" = "carrier_cod_vnd" - "expected_cod_vnd"
                AND "suspected_amount_vnd" = abs("difference_vnd")
                AND sign("difference_vnd") = CASE "outcome"
                    WHEN 'MATCHED' THEN 0 WHEN 'COD_SHORT' THEN -1 ELSE 1 END
            ELSE
                "expected_cod_vnd" IS NULL AND "difference_vnd" IS NULL
                AND "suspected_amount_vnd" = 0
        END
    );
