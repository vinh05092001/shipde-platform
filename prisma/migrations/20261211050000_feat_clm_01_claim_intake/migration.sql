-- Allow unverified deadlines and durable intake replays without rewriting legacy claims.
ALTER TABLE "claims"
  ALTER COLUMN "deadline_at" DROP NOT NULL,
  ADD COLUMN "intake_key" VARCHAR(128),
  ADD COLUMN "intake_hash" CHAR(64),
  ADD COLUMN "intake_note" TEXT,
  ADD CONSTRAINT "claims_intake_key_hash_check"
    CHECK (("intake_key" IS NULL) = ("intake_hash" IS NULL));

CREATE UNIQUE INDEX "claims_merchant_intake_key" ON "claims" ("merchant_id", "intake_key");
-- Legacy rows still count in the service's duplicate check. Do not rewrite or invalidate them.
CREATE UNIQUE INDEX "claims_one_open_intake_per_type"
  ON "claims" ("merchant_id", "shipment_id", "claim_type")
  WHERE "intake_key" IS NOT NULL AND "status" <> 'CLOSED';
