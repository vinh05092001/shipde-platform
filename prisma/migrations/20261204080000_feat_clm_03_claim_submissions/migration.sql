-- FEAT-CLM-03 A1: one confirmed submission per claim. Additive only.
-- The idempotency record and the submission are the same row: tenant, operation (claim), key,
-- request hash, mode and the carrier outcome. Rows are never deleted by the application.
CREATE TABLE "claim_submissions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "mode" VARCHAR(16) NOT NULL,
    "carrier_status" VARCHAR(24) NOT NULL,
    "submitted_by" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "claim_submissions_pkey" PRIMARY KEY ("id")
);

-- D4: one submission per claim, so a claim is never sent twice; one key per shop.
CREATE UNIQUE INDEX "claim_submissions_claim_id_key" ON "claim_submissions"("claim_id");
CREATE UNIQUE INDEX "claim_submissions_merchant_id_idempotency_key_key" ON "claim_submissions"("merchant_id", "idempotency_key");

ALTER TABLE "claim_submissions" ADD CONSTRAINT "claim_submissions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "claim_submissions" ADD CONSTRAINT "claim_submissions_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed value sets (D3, D5): A1 writes only a confirmed submission whose carrier step is manual.
ALTER TABLE "claim_submissions" ADD CONSTRAINT "claim_submissions_values_check" CHECK (
  "mode" IN ('CONFIRMED')
  AND "carrier_status" IN ('MANUAL_REQUIRED')
  AND "idempotency_key" <> ''
  AND "request_hash" ~ '^[0-9a-f]{64}$'
);
