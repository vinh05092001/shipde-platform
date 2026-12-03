-- FEAT-CLM-04 A1: append-only claim follow-up steps. Additive only.
-- Each row is one step (carrier reference, carrier response or supplement) and also that step's
-- idempotency record: tenant, key and request hash. Rows are never updated or deleted by the app.
CREATE TABLE "claim_tracking_events" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "carrier_reference" VARCHAR(64),
    "outcome" VARCHAR(24),
    "accepted_amount" BIGINT,
    "status_after" VARCHAR(16) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "claim_tracking_events_pkey" PRIMARY KEY ("id")
);

-- D4: one key per shop.
CREATE UNIQUE INDEX "claim_tracking_events_merchant_id_idempotency_key_key" ON "claim_tracking_events"("merchant_id", "idempotency_key");
CREATE INDEX "claim_tracking_events_merchant_id_claim_id_recorded_at_idx" ON "claim_tracking_events"("merchant_id", "claim_id", "recorded_at");

ALTER TABLE "claim_tracking_events" ADD CONSTRAINT "claim_tracking_events_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "claim_tracking_events" ADD CONSTRAINT "claim_tracking_events_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- D2/D3: closed value sets, and each kind carries exactly its own fields.
-- NULL-safe: a CHECK passes on UNKNOWN, so every nullable column is tested with IS [NOT] NULL
-- before any IN or comparison (`NULL IN (...)` alone would let a NULL outcome through).
ALTER TABLE "claim_tracking_events" ADD CONSTRAINT "claim_tracking_events_values_check" CHECK (
  "idempotency_key" <> ''
  AND "request_hash" ~ '^[0-9a-f]{64}$'
  AND (
    ("kind" IN ('CARRIER_REFERENCE')
      AND "carrier_reference" IS NOT NULL AND "carrier_reference" <> ''
      AND "outcome" IS NULL AND "accepted_amount" IS NULL
      AND "status_after" IN ('IN_REVIEW'))
    OR ("kind" IN ('CARRIER_RESPONSE')
      AND "carrier_reference" IS NULL
      AND "outcome" IS NOT NULL
      AND "outcome" IN ('ACCEPTED_FULL', 'ACCEPTED_PARTIAL', 'REJECTED')
      AND "accepted_amount" IS NOT NULL AND "accepted_amount" >= 0
      AND "status_after" IN ('ACCEPTED', 'REJECTED'))
    OR ("kind" IN ('SUPPLEMENT')
      AND "carrier_reference" IS NULL AND "outcome" IS NULL AND "accepted_amount" IS NULL
      AND "status_after" IN ('SUBMITTED'))
  )
);
