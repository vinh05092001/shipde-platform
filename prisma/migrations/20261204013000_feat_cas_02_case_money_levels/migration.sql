-- FEAT-CAS-02 A1: the four money levels of a case stay separate (BR-CAS-02). Additive only.
-- NULL means the level has not been established yet; 0 is a real, recorded amount (D2).
ALTER TABLE "finding_cases"
  ADD COLUMN "verified_vnd" BIGINT,
  ADD COLUMN "accepted_vnd" BIGINT,
  ADD COLUMN "received_vnd" BIGINT;

-- Each level is integer VND within the API's safe integer range, the same bound as suspected_vnd.
ALTER TABLE "finding_cases" ADD CONSTRAINT "finding_cases_money_levels_check" CHECK (
  ("verified_vnd" IS NULL OR "verified_vnd" BETWEEN 0 AND 9007199254740991)
  AND ("accepted_vnd" IS NULL OR "accepted_vnd" BETWEEN 0 AND 9007199254740991)
  AND ("received_vnd" IS NULL OR "received_vnd" BETWEEN 0 AND 9007199254740991)
);
