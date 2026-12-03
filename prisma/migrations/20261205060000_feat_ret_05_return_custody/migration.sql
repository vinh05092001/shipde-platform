-- FEAT-RET-05 Slice A1: the chain of custody of a return record. One append-only table holds every
-- handover between staff and every read of the custody history, each sealed into a hash chain.
CREATE TABLE "return_custody_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "return_record_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "event_type" VARCHAR(16) NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "from_user_id" UUID,
    "to_user_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "prev_hash" CHAR(64),
    "event_hash" CHAR(64) NOT NULL,
    "idempotency_key" VARCHAR(128),
    "request_hash" CHAR(64),

    CONSTRAINT "return_custody_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_custody_events_type_check" CHECK ("event_type" IN ('HANDOVER', 'ACCESS')),
    CONSTRAINT "return_custody_events_seq_check" CHECK ("seq" >= 1),
    -- The first event of a chain has no predecessor; every later one names it.
    CONSTRAINT "return_custody_events_prev_check" CHECK (("seq" = 1) = ("prev_hash" IS NULL)),
    CONSTRAINT "return_custody_events_hash_check" CHECK (
        "event_hash" ~ '^[0-9a-f]{64}$' AND ("prev_hash" IS NULL OR "prev_hash" ~ '^[0-9a-f]{64}$')
    ),
    -- A handover always names its receiver and its idempotency record; an access names neither.
    CONSTRAINT "return_custody_events_shape_check" CHECK (
        ("event_type" = 'HANDOVER' AND "to_user_id" IS NOT NULL
            AND ("from_user_id" IS NULL OR "from_user_id" <> "to_user_id")
            AND "idempotency_key" IS NOT NULL AND char_length("idempotency_key") BETWEEN 16 AND 128
            AND "request_hash" IS NOT NULL AND "request_hash" ~ '^[0-9a-f]{64}$')
        OR ("event_type" = 'ACCESS' AND "from_user_id" IS NULL AND "to_user_id" IS NULL
            AND "idempotency_key" IS NULL AND "request_hash" IS NULL)
    )
);

CREATE UNIQUE INDEX "return_custody_events_return_record_id_seq_key" ON "return_custody_events"("return_record_id", "seq");
-- One Idempotency-Key per shop names one handover forever; access rows carry no key (NULLs differ).
CREATE UNIQUE INDEX "return_custody_events_merchant_id_idempotency_key_key" ON "return_custody_events"("merchant_id", "idempotency_key");
CREATE INDEX "return_custody_events_return_record_id_event_type_seq_idx" ON "return_custody_events"("return_record_id", "event_type", "seq");

ALTER TABLE "return_custody_events" ADD CONSTRAINT "return_custody_events_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The event's return must belong to the event's shop: a composite key, so no row can pair one
-- shop's merchant_id with another shop's return_record_id.
CREATE UNIQUE INDEX "return_records_merchant_id_id_key" ON "return_records"("merchant_id", "id");
ALTER TABLE "return_custody_events" ADD CONSTRAINT "return_custody_events_merchant_id_return_record_id_fkey" FOREIGN KEY ("merchant_id", "return_record_id") REFERENCES "return_records"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only: a recorded event is never rewritten (rows leave only with their return record).
CREATE OR REPLACE FUNCTION return_custody_events_no_update() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'return_custody_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_return_custody_events_no_update
    BEFORE UPDATE ON "return_custody_events"
    FOR EACH ROW EXECUTE FUNCTION return_custody_events_no_update();
