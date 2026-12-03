-- FEAT-CAR-04 A2: lease of the connect-queue consumer on the durable verification request.
-- Additive only. Existing rows start unclaimed with no attempt.
ALTER TABLE "carrier_test_requests" ADD COLUMN     "claim_token" UUID,
ADD COLUMN     "lease_until" TIMESTAMPTZ,
ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "carrier_test_requests" ADD CONSTRAINT "carrier_test_requests_attempts_check"
  CHECK ("attempts" >= 0);
-- A claim always carries its lease; an unclaimed row has neither.
ALTER TABLE "carrier_test_requests" ADD CONSTRAINT "carrier_test_requests_claim_check"
  CHECK (("claim_token" IS NULL) = ("lease_until" IS NULL));

-- CreateIndex
CREATE INDEX "carrier_test_requests_queue_idx" ON "carrier_test_requests"("operation", "status", "lease_until");
