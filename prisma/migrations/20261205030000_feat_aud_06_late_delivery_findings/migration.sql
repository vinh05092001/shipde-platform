-- FEAT-AUD-06 Slice A1: one late-delivery check result per line of a staged carrier statement and
-- reference hours. Milestone times are snapshots of the shipment's tracking events, so a result never
-- changes. A candidate only (BR-AUD-05): no money column and no verified evidence level.
-- CreateTable
CREATE TABLE "late_delivery_findings" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "reference_hours" INTEGER NOT NULL,
    "row_number" INTEGER NOT NULL,
    "waybill" VARCHAR(64) NOT NULL,
    "shipment_id" UUID,
    "outcome" VARCHAR(16) NOT NULL,
    "picked_up_at" TIMESTAMPTZ,
    "delivered_at" TIMESTAMPTZ,
    "transit_minutes" INTEGER,
    "over_minutes" INTEGER,
    "delivery_attempts" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "late_delivery_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "late_delivery_findings_merchant_id_outcome_idx" ON "late_delivery_findings"("merchant_id", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "late_delivery_findings_import_id_reference_hours_row_number_key" ON "late_delivery_findings"("import_id", "reference_hours", "row_number");

-- AddForeignKey
ALTER TABLE "late_delivery_findings" ADD CONSTRAINT "late_delivery_findings_import_id_merchant_id_fkey" FOREIGN KEY ("import_id", "merchant_id") REFERENCES "carrier_statement_imports"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "late_delivery_findings" ADD CONSTRAINT "late_delivery_findings_import_id_row_number_fkey" FOREIGN KEY ("import_id", "row_number") REFERENCES "carrier_statement_import_lines"("import_id", "row_number") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed outcome vocabulary and the arithmetic of each outcome (FEAT-AUD-06 D2-D5).
ALTER TABLE "late_delivery_findings"
    ADD CONSTRAINT "late_delivery_findings_outcome_check" CHECK (
        "outcome" IN ('ON_TIME', 'LATE_SUSPECTED', 'NOT_DELIVERED', 'NO_SHIPMENT', 'UNVERIFIABLE')
    ),
    ADD CONSTRAINT "late_delivery_findings_text_check" CHECK (
        "waybill" <> '' AND "row_number" >= 1 AND "reference_hours" BETWEEN 1 AND 720
    ),
    ADD CONSTRAINT "late_delivery_findings_attempts_check" CHECK ("delivery_attempts" >= 0),
    ADD CONSTRAINT "late_delivery_findings_shipment_check" CHECK (
        ("outcome" = 'NO_SHIPMENT') = ("shipment_id" IS NULL)
    ),
    ADD CONSTRAINT "late_delivery_findings_compared_check" CHECK (
        CASE
            WHEN "outcome" IN ('ON_TIME', 'LATE_SUSPECTED') THEN
                "picked_up_at" IS NOT NULL
                AND "delivered_at" IS NOT NULL
                AND "delivery_attempts" IS NOT NULL
                AND "transit_minutes" IS NOT NULL
                AND "over_minutes" IS NOT NULL
                AND "transit_minutes" = FLOOR(EXTRACT(EPOCH FROM ("delivered_at" - "picked_up_at")) / 60)
                AND "over_minutes" = "transit_minutes" - "reference_hours" * 60
                AND ("over_minutes" > 0) = ("outcome" = 'LATE_SUSPECTED')
            WHEN "outcome" = 'UNVERIFIABLE' THEN
                "transit_minutes" IS NULL
                AND "over_minutes" IS NULL
                AND "delivery_attempts" IS NOT NULL
                AND ("picked_up_at" IS NULL OR "delivered_at" IS NULL OR "delivered_at" < "picked_up_at")
            ELSE
                "picked_up_at" IS NULL
                AND "delivered_at" IS NULL
                AND "transit_minutes" IS NULL
                AND "over_minutes" IS NULL
                AND "delivery_attempts" IS NULL
        END
    );
