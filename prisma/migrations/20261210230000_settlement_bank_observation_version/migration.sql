-- Historical values remain unverified observations; no bank allocation is inferred.
ALTER TABLE "settlement_batches"
  ADD COLUMN "bank_observation_version" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "settlement_batches_bank_observation_version_check"
    CHECK ("bank_observation_version" >= 0);
