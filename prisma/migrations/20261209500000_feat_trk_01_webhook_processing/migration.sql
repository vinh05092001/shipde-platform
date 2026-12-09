-- FEAT-TRK-01 processing slice: work state for stored carrier webhook deliveries. Additive only.
-- carrier_webhook_events stays append-only (its BEFORE UPDATE trigger is untouched); every
-- claim, retry and outcome is written to this side table instead.
CREATE TABLE "carrier_webhook_processing" (
    "event_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_token" UUID,
    "last_error" VARCHAR(48),
    "stored_events" INTEGER NOT NULL DEFAULT 0,
    "processed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_webhook_processing_pkey" PRIMARY KEY ("event_id")
);

ALTER TABLE "carrier_webhook_processing" ADD CONSTRAINT "carrier_webhook_processing_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "carrier_webhook_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "carrier_webhook_processing" ADD CONSTRAINT "carrier_webhook_processing_status_check"
  CHECK ("status" IN ('PENDING', 'FAILED', 'PROCESSED', 'UNMAPPED', 'DEAD_LETTER'));
ALTER TABLE "carrier_webhook_processing" ADD CONSTRAINT "carrier_webhook_processing_counts_check"
  CHECK ("attempts" >= 0 AND "stored_events" >= 0);
-- Reason codes only, never a driver message or payload text.
ALTER TABLE "carrier_webhook_processing" ADD CONSTRAINT "carrier_webhook_processing_last_error_check"
  CHECK ("last_error" IS NULL OR "last_error" ~ '^[A-Z][A-Z0-9_]{0,47}$');

-- Due work only: the processor claims from this partial index with FOR UPDATE SKIP LOCKED.
CREATE INDEX "carrier_webhook_processing_due_idx" ON "carrier_webhook_processing"("next_attempt_at")
  WHERE "status" IN ('PENDING', 'FAILED');

-- Backfill: every delivery stored before this slice is processed once, oldest first.
INSERT INTO "carrier_webhook_processing" ("event_id", "next_attempt_at")
SELECT "id", "received_at" FROM "carrier_webhook_events"
ON CONFLICT ("event_id") DO NOTHING;
