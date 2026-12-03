-- FEAT-CLP-01 A2: review and activation metadata on claim_policy_versions. Additive only.
ALTER TABLE "claim_policy_versions"
  ADD COLUMN "submitted_by" UUID,
  ADD COLUMN "submitted_at" TIMESTAMPTZ,
  ADD COLUMN "reviewed_by" UUID,
  ADD COLUMN "reviewed_at" TIMESTAMPTZ,
  ADD COLUMN "review_note" VARCHAR(500);

-- Replace A1 status-only-DRAFT clause with the full A2 lifecycle while preserving all A1 checks.
ALTER TABLE "claim_policy_versions"
  DROP CONSTRAINT "claim_policy_versions_values_check";

ALTER TABLE "claim_policy_versions"
  ADD CONSTRAINT "claim_policy_versions_values_check" CHECK (
    "status" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
    AND "claim_category" IN ('LOST', 'DAMAGED', 'FEE', 'COD')
    AND "trigger_event" IN ('PICKED_UP', 'DELIVERED', 'RETURN_RECEIVED', 'STATEMENT_RECEIVED')
    AND "version" >= 1
    AND "deadline_days" BETWEEN 1 AND 365
    AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
  );

-- Lifecycle metadata consistency per status (FEAT-CLP-01 A2).
ALTER TABLE "claim_policy_versions"
  ADD CONSTRAINT "claim_policy_versions_review_consistency_check" CHECK (
    (
      "status" = 'DRAFT'
      AND "submitted_by" IS NULL
      AND "submitted_at" IS NULL
      AND "reviewed_by" IS NULL
      AND "reviewed_at" IS NULL
      AND "review_note" IS NULL
    )
    OR (
      "status" = 'PENDING_REVIEW'
      AND "submitted_by" IS NOT NULL
      AND "submitted_at" IS NOT NULL
      AND "reviewed_by" IS NULL
      AND "reviewed_at" IS NULL
      AND "review_note" IS NULL
    )
    OR (
      "status" = 'APPROVED'
      AND "submitted_by" IS NOT NULL
      AND "submitted_at" IS NOT NULL
      AND "reviewed_by" IS NOT NULL
      AND "reviewed_at" IS NOT NULL
      AND "review_note" IS NULL
    )
    OR (
      "status" = 'REJECTED'
      AND "submitted_by" IS NOT NULL
      AND "submitted_at" IS NOT NULL
      AND "reviewed_by" IS NOT NULL
      AND "reviewed_at" IS NOT NULL
      AND "review_note" IS NOT NULL
      AND "review_note" <> ''
    )
  );
