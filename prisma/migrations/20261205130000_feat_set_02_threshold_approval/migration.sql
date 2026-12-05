-- FEAT-SET-02 A2: approval by a different user and one effective threshold per account and date.
-- AlterTable
ALTER TABLE "settlement_threshold_versions" ADD COLUMN "approved_by" UUID,
ADD COLUMN "approved_at" TIMESTAMPTZ;

-- D10: DRAFT or APPROVED; an APPROVED row always records who approved it and when, a DRAFT never.
ALTER TABLE "settlement_threshold_versions" DROP CONSTRAINT "settlement_threshold_versions_values_check";
ALTER TABLE "settlement_threshold_versions" ADD CONSTRAINT "settlement_threshold_versions_values_check" CHECK (
  "status" IN ('DRAFT', 'APPROVED')
  AND "version" >= 1
  AND "minimum_remittance_vnd" BETWEEN 0 AND 1000000000000
  AND "source_reference" ~ '[^[:space:]]'
  AND (
    ("status" = 'DRAFT' AND "approved_by" IS NULL AND "approved_at" IS NULL)
    OR ("status" = 'APPROVED' AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL)
  )
);

-- D11: at most one APPROVED version per account and start date, so exactly zero or one version is
-- effective on any date (the greatest start date on or before it).
CREATE UNIQUE INDEX "settlement_threshold_versions_approved_effective_key"
  ON "settlement_threshold_versions"("merchant_id", "carrier_account_id", "effective_from")
  WHERE "status" = 'APPROVED';
