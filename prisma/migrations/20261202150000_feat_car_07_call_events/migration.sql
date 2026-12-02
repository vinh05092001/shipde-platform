-- FEAT-CAR-07 A1: append-only carrier call outcomes behind the connector health view.
-- Additive only. Rows carry no request/response payload, credential or recipient data.
-- CreateTable
CREATE TABLE "carrier_call_events" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "operation" VARCHAR(32) NOT NULL,
    "outcome" VARCHAR(24) NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_call_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "carrier_call_events_merchant_id_account_id_occurred_at_idx" ON "carrier_call_events"("merchant_id", "account_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "carrier_call_events" ADD CONSTRAINT "carrier_call_events_merchant_id_account_id_fkey" FOREIGN KEY ("merchant_id", "account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Normalized outcomes and a bounded latency (FEAT-CAR-07 D2).
ALTER TABLE "carrier_call_events" ADD CONSTRAINT "carrier_call_events_outcome_check"
  CHECK ("outcome" IN ('SUCCEEDED', 'REJECTED', 'OUTCOME_UNKNOWN', 'TEMPORARILY_UNAVAILABLE'));
ALTER TABLE "carrier_call_events" ADD CONSTRAINT "carrier_call_events_latency_ms_check"
  CHECK ("latency_ms" BETWEEN 0 AND 600000);

-- Append-only (D1): a recorded outcome is never rewritten. Delete stays possible for account
-- cascade and a later retention job.
CREATE FUNCTION carrier_call_events_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'carrier_call_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER carrier_call_events_no_update BEFORE UPDATE ON "carrier_call_events"
    FOR EACH ROW EXECUTE FUNCTION carrier_call_events_append_only();
