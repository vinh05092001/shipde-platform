-- FEAT-TRK-02 A1: per-shipment tracking polling/backfill schedule. Additive only.
CREATE TABLE "tracking_poll_states" (
    "shipment_id" UUID NOT NULL,
    "next_poll_at" TIMESTAMPTZ,
    "claim_token" UUID,
    "last_polled_at" TIMESTAMPTZ,
    "last_outcome" VARCHAR(24),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_unmapped" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_poll_states_pkey" PRIMARY KEY ("shipment_id")
);

CREATE INDEX "tracking_poll_states_next_poll_at_idx" ON "tracking_poll_states"("next_poll_at");

ALTER TABLE "tracking_poll_states" ADD CONSTRAINT "tracking_poll_states_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The outcome list matches POLL_OUTCOMES in apps/api/src/tracking-poll/poll-policy.ts.
ALTER TABLE "tracking_poll_states" ADD CONSTRAINT "tracking_poll_states_last_outcome_check"
  CHECK ("last_outcome" IS NULL OR "last_outcome" IN ('SUCCEEDED', 'FINAL', 'SKIPPED', 'NOT_FOUND',
    'REJECTED', 'RATE_LIMITED', 'UNAVAILABLE', 'INVALID_RESPONSE', 'TIMEOUT', 'DEFERRED'));
ALTER TABLE "tracking_poll_states" ADD CONSTRAINT "tracking_poll_states_counts_check"
  CHECK ("consecutive_failures" BETWEEN 0 AND 1000 AND "last_unmapped" BETWEEN 0 AND 500);
-- A shipment no longer polled (FINAL or SKIPPED) has no due time; every other row has one.
ALTER TABLE "tracking_poll_states" ADD CONSTRAINT "tracking_poll_states_schedule_check"
  CHECK (CASE WHEN "last_outcome" IN ('FINAL', 'SKIPPED') THEN "next_poll_at" IS NULL
    ELSE "next_poll_at" IS NOT NULL END);
