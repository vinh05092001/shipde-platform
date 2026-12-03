-- FEAT-RATE-03 A1: maker-checker review of rate versions. Additive only.
ALTER TABLE "rate_contract_versions"
  ADD COLUMN "submitted_by" UUID,
  ADD COLUMN "submitted_at" TIMESTAMPTZ,
  ADD COLUMN "reviewed_by" UUID,
  ADD COLUMN "reviewed_at" TIMESTAMPTZ,
  ADD COLUMN "review_note" VARCHAR(500);

-- The FEAT-RATE-02 check allowed DRAFT only; every other A1 bound is kept unchanged.
ALTER TABLE "rate_contract_versions" DROP CONSTRAINT "rate_contract_versions_values_check";

ALTER TABLE "rate_contract_versions" ADD CONSTRAINT "rate_contract_versions_values_check" CHECK (
  "status" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
  AND "vat_rounding" IN ('HALF_UP', 'UP', 'DOWN')
  AND "version" >= 1
  AND "service_code" ~ '^[A-Z0-9][A-Z0-9_]{0,63}$'
  AND length(btrim("source_reference")) > 0
  AND ("volumetric_divisor" IS NULL OR "volumetric_divisor" BETWEEN 1000 AND 20000)
  AND "weight_rounding_step_g" BETWEEN 1 AND 10000
  AND "vat_rate_bps" BETWEEN 0 AND 10000
  AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);

-- Review metadata per status (D3), and the maker-checker rule itself as a backstop (D2): the
-- reviewer is never the author or the submitter.
ALTER TABLE "rate_contract_versions" ADD CONSTRAINT "rate_contract_versions_review_check" CHECK (
  ("status" = 'DRAFT'
    AND "submitted_by" IS NULL AND "submitted_at" IS NULL
    AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL AND "review_note" IS NULL)
  OR ("status" = 'PENDING_REVIEW'
    AND "submitted_by" IS NOT NULL AND "submitted_at" IS NOT NULL
    AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL AND "review_note" IS NULL)
  OR ("status" = 'APPROVED'
    AND "submitted_by" IS NOT NULL AND "submitted_at" IS NOT NULL
    AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL AND "review_note" IS NULL
    AND "reviewed_by" <> "created_by" AND "reviewed_by" <> "submitted_by")
  OR ("status" = 'REJECTED'
    AND "submitted_by" IS NOT NULL AND "submitted_at" IS NOT NULL
    AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL
    AND "review_note" IS NOT NULL AND length(btrim("review_note")) > 0
    AND "reviewed_by" <> "created_by" AND "reviewed_by" <> "submitted_by")
);
