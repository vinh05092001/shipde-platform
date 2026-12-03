-- FEAT-SEC-01 A1: per-shop retention period for each data class. Additive only.
CREATE TABLE "retention_policies" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "data_class" VARCHAR(32) NOT NULL,
    "retention_days" INTEGER,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retention_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "retention_policies_merchant_id_data_class_key" ON "retention_policies"("merchant_id", "data_class");

ALTER TABLE "retention_policies" ADD CONSTRAINT "retention_policies_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed value sets (FEAT-SEC-01 D2, D3); NULL retention_days means no automatic deletion.
ALTER TABLE "retention_policies" ADD CONSTRAINT "retention_policies_values_check" CHECK (
  "data_class" IN ('SOURCE_ORDER_PII', 'IMPORT_RAW_FILES', 'EXPORT_FILES', 'EVIDENCE_MEDIA')
  AND ("retention_days" IS NULL OR "retention_days" BETWEEN 30 AND 3650)
);
