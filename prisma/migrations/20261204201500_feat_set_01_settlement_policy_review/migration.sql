-- FEAT-SET-01 A2: review metadata on settlement_policy_versions. Additive only.
ALTER TABLE "settlement_policy_versions"
  ADD COLUMN "submitted_by" UUID,
  ADD COLUMN "submitted_at" TIMESTAMPTZ,
  ADD COLUMN "reviewed_by" UUID,
  ADD COLUMN "reviewed_at" TIMESTAMPTZ,
  ADD COLUMN "review_note" VARCHAR(500);

-- The A1 check allowed DRAFT only; every other A1 clause is kept unchanged.
ALTER TABLE "settlement_policy_versions" DROP CONSTRAINT "settlement_policy_versions_values_check";

ALTER TABLE "settlement_policy_versions" ADD CONSTRAINT "settlement_policy_versions_values_check" CHECK (
  "status" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
  AND "version" >= 1
  AND "eligibility_days_after_delivery" BETWEEN 0 AND 90
  AND "transfer_lag_business_days" BETWEEN 0 AND 30
  AND array_ndims("batch_weekdays") = 1
  AND cardinality("batch_weekdays") BETWEEN 1 AND 7
  AND "batch_weekdays" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]
  AND "settlement_policy_list_is_set"("batch_weekdays")
  AND COALESCE(array_ndims("holidays"), 1) = 1
  AND cardinality("holidays") <= 60
  AND "settlement_policy_list_is_set"("holidays")
  AND "batch_cutoff_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND "source_reference" ~ '[^[:space:]]'
  AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);

-- Review metadata matches the status (FEAT-SET-01 D10): who submitted, who reviewed, and a
-- non-blank note only on a rejection. Every required value is IS NOT NULL: a NULL comparison or
-- regex result would make its branch NULL, and a NULL CHECK passes.
ALTER TABLE "settlement_policy_versions" ADD CONSTRAINT "settlement_policy_versions_review_check" CHECK (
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
    AND "reviewed_by" <> "created_by" AND "reviewed_by" <> "submitted_by"
    AND "review_note" IS NOT NULL AND "review_note" ~ '[^[:space:]]')
);
