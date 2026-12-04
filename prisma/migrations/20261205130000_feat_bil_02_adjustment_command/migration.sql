-- FEAT-BIL-02 Slice A2: the adjustment command's idempotency record (D12). Additive only.
-- Nullable because the table predates the command; every row the command writes carries both.
ALTER TABLE "billing_adjustments" ADD COLUMN "idempotency_key" VARCHAR(128);
ALTER TABLE "billing_adjustments" ADD COLUMN "request_hash" CHAR(64);
ALTER TABLE "billing_adjustments" ADD CONSTRAINT "billing_adjustments_idempotency_check" CHECK (("idempotency_key" IS NULL) = ("request_hash" IS NULL));

-- One key per shop: the same key replays its adjustment or conflicts.
CREATE UNIQUE INDEX "billing_adjustments_merchant_id_idempotency_key_key" ON "billing_adjustments"("merchant_id", "idempotency_key");
