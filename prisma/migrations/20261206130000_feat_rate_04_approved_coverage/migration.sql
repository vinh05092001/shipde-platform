-- FEAT-RATE-04 A1: effective version selection needs non-overlapping approved coverage. Additive.
-- btree_gist gives GiST the `=` operator on uuid and varchar; it is a trusted contrib extension
-- (PostgreSQL 13+), so the database owner can create it without superuser.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- The status vocabulary of the rate version lifecycle (FEAT-RATE-03 D1). This recreates the
-- FEAT-RATE-02 value check with exactly the body FEAT-RATE-03 writes, so either migration order
-- leaves the same constraint, including RATE-03's trim()-equivalent blank test on source_reference
-- and its NOT VALID clause (grandfathered FEAT-RATE-02 rows stay); every FEAT-RATE-02 bound is unchanged.
ALTER TABLE "rate_contract_versions" DROP CONSTRAINT "rate_contract_versions_values_check";

ALTER TABLE "rate_contract_versions" ADD CONSTRAINT "rate_contract_versions_values_check" CHECK (
  "status" IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED')
  AND "vat_rounding" IN ('HALF_UP', 'UP', 'DOWN')
  AND "version" >= 1
  AND "service_code" ~ '^[A-Z0-9][A-Z0-9_]{0,63}$'
  AND "source_reference" ~ '[^	-    -     　﻿]'
  AND ("volumetric_divisor" IS NULL OR "volumetric_divisor" BETWEEN 1000 AND 20000)
  AND "weight_rounding_step_g" BETWEEN 1 AND 10000
  AND "vat_rate_bps" BETWEEN 0 AND 10000
  AND ("effective_to" IS NULL OR "effective_to" >= "effective_from")
) NOT VALID;

-- D4: two APPROVED versions of one shop, carrier account and service never cover the same day.
-- Both ends are inclusive ('[]'); a NULL effective_to is open-ended. Drafts, pending and rejected
-- versions may overlap freely. The constraint holds under any isolation level and concurrent
-- approvals: the second one to commit fails with exclusion_violation (SQLSTATE 23P01).
ALTER TABLE "rate_contract_versions" ADD CONSTRAINT "rate_contract_versions_approved_coverage_excl"
  EXCLUDE USING gist (
    "merchant_id" WITH =,
    "carrier_account_id" WITH =,
    "service_code" WITH =,
    daterange("effective_from", "effective_to", '[]') WITH &&
  ) WHERE ("status" = 'APPROVED');
