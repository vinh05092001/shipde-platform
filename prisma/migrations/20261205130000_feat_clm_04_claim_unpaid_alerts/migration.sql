-- FEAT-CLM-04 A2 (D12): accepted-but-unpaid alerts. Additive only.
-- One row per claim and aging tier, written with its EVT-COM-09-14 outbox row; resolved_at is set
-- once, when the claim stops being accepted-but-unpaid and the resolution row is written.
CREATE TABLE "claim_unpaid_alerts" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "aging_tier" INTEGER NOT NULL,
    "emitted_at" TIMESTAMPTZ NOT NULL,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "claim_unpaid_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "claim_unpaid_alerts_values_check" CHECK (
      "aging_tier" > 0 AND ("resolved_at" IS NULL OR "resolved_at" >= "emitted_at")
    )
);

-- At most one alert per claim and tier (the EVT-COM-09-14 fingerprint is claim_id:aging_tier).
CREATE UNIQUE INDEX "claim_unpaid_alerts_claim_id_aging_tier_key" ON "claim_unpaid_alerts"("claim_id", "aging_tier");
CREATE INDEX "claim_unpaid_alerts_merchant_id_resolved_at_idx" ON "claim_unpaid_alerts"("merchant_id", "resolved_at");

ALTER TABLE "claim_unpaid_alerts" ADD CONSTRAINT "claim_unpaid_alerts_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "claim_unpaid_alerts" ADD CONSTRAINT "claim_unpaid_alerts_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
