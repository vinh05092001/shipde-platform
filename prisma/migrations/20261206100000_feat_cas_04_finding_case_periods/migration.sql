-- FEAT-CAS-04 A1: carry-forward is a case-period link, not a case state (BR-CAS-03). Additive only.
-- CreateIndex: target of the tenant-pinned foreign key below (the id alone is already unique).
CREATE UNIQUE INDEX "finding_cases_id_merchant_id_key" ON "finding_cases"("id", "merchant_id");

-- CreateTable
CREATE TABLE "finding_case_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "carried_by" UUID NOT NULL,
    "carried_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finding_case_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "finding_case_periods_merchant_id_period_idx" ON "finding_case_periods"("merchant_id", "period");

-- CreateIndex: one link per case and period (D4).
CREATE UNIQUE INDEX "finding_case_periods_case_id_period_key" ON "finding_case_periods"("case_id", "period");

-- AddForeignKey: the link always belongs to its case's own shop.
ALTER TABLE "finding_case_periods" ADD CONSTRAINT "finding_case_periods_case_id_merchant_id_fkey" FOREIGN KEY ("case_id", "merchant_id") REFERENCES "finding_cases"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The period is a `YYYY-MM` calendar month (D2).
ALTER TABLE "finding_case_periods" ADD CONSTRAINT "finding_case_periods_period_check" CHECK (
  "period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
);
