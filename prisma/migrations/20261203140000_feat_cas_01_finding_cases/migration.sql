-- FEAT-CAS-01 A1: one case per finding (BR-CAS-01). Additive only.
-- CreateIndex: target of the tenant-pinned foreign key below (the id alone is already unique).
CREATE UNIQUE INDEX "discrepancies_id_merchant_id_key" ON "discrepancies"("id", "merchant_id");

-- CreateTable
CREATE TABLE "finding_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "discrepancy_id" UUID NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "suspected_vnd" BIGINT NOT NULL,
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finding_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "finding_cases_merchant_id_status_idx" ON "finding_cases"("merchant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "finding_cases_discrepancy_id_key" ON "finding_cases"("discrepancy_id");

-- AddForeignKey: the case always belongs to its finding's own shop.
ALTER TABLE "finding_cases" ADD CONSTRAINT "finding_cases_discrepancy_id_merchant_id_fkey" FOREIGN KEY ("discrepancy_id", "merchant_id") REFERENCES "discrepancies"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed value set: the discrepancy-case states of STATE-MACHINES.md (D3). A1 writes SUSPECTED only.
-- The suspected amount is integer VND within the API's safe integer range (D5).
ALTER TABLE "finding_cases" ADD CONSTRAINT "finding_cases_values_check" CHECK (
  "status" IN ('SUSPECTED', 'NEEDS_DATA', 'INTERNALLY_VERIFIED', 'DISMISSED', 'READY_TO_SUBMIT',
    'SUBMITTED', 'CARRIER_ACCEPTED_FULL', 'CARRIER_ACCEPTED_PARTIAL', 'CARRIER_REJECTED',
    'SUPPLEMENTING', 'ACCEPTED_UNPAID', 'PARTIALLY_RECOVERED', 'RECOVERED_FULL', 'CLOSED_RECOVERED',
    'CLOSED_UNRECOVERED')
  AND "suspected_vnd" BETWEEN 0 AND 9007199254740991
);
