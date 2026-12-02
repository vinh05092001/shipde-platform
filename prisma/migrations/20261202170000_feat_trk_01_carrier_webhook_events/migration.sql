-- FEAT-TRK-01 A1: append-only ledger of verified carrier webhook deliveries (BR-TRK-01, BR-TRK-02).
-- Additive only.
CREATE TABLE "carrier_webhook_events" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "dedupe_key" VARCHAR(135) NOT NULL,
    "provider_event_id" VARCHAR(128),
    "body_sha256" CHAR(64) NOT NULL,
    "raw_body" BYTEA NOT NULL,
    "signed_at" TIMESTAMPTZ NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "carrier_webhook_events_pkey" PRIMARY KEY ("id")
);

-- One stored delivery per account and provider event id, or per body when the carrier sends no id.
CREATE UNIQUE INDEX "carrier_webhook_events_carrier_account_id_dedupe_key_key" ON "carrier_webhook_events"("carrier_account_id", "dedupe_key");

CREATE INDEX "carrier_webhook_events_merchant_id_received_at_idx" ON "carrier_webhook_events"("merchant_id", "received_at");

ALTER TABLE "carrier_webhook_events" ADD CONSTRAINT "carrier_webhook_events_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The dedupe key is derived from the event id or the body hash, never free text (D5).
ALTER TABLE "carrier_webhook_events" ADD CONSTRAINT "carrier_webhook_events_body_sha256_check"
  CHECK ("body_sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "carrier_webhook_events" ADD CONSTRAINT "carrier_webhook_events_raw_body_check"
  CHECK (octet_length("raw_body") BETWEEN 1 AND 65536);
ALTER TABLE "carrier_webhook_events" ADD CONSTRAINT "carrier_webhook_events_dedupe_key_check"
  CHECK (
    -- Each branch tests provider_event_id for NULL first, so the CHECK is TRUE or FALSE, never NULL.
    ("provider_event_id" IS NULL AND "dedupe_key" = 'sha256:' || "body_sha256")
    OR ("provider_event_id" IS NOT NULL
      AND "provider_event_id" ~ '^[A-Za-z0-9._-]{1,128}$'
      AND "dedupe_key" = 'event:' || "provider_event_id")
  );

-- BR-TRK-01: a stored delivery is never rewritten. Deletion stays possible for tenant removal
-- (cascade) and the retention purge of a later slice.
CREATE OR REPLACE FUNCTION carrier_webhook_events_append_only() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'carrier_webhook_events is append-only' USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_carrier_webhook_events_append_only
  BEFORE UPDATE ON "carrier_webhook_events"
  FOR EACH ROW EXECUTE FUNCTION carrier_webhook_events_append_only();
