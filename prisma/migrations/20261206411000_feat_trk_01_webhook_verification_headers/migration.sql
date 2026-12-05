-- Old deliveries have no recoverable sender signature or original timestamp text.
ALTER TABLE "carrier_webhook_events"
    ADD COLUMN "timestamp_text" VARCHAR(12),
    ADD COLUMN "sender_signature" VARCHAR(67);
