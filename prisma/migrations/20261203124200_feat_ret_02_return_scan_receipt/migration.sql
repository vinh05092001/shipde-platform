-- FEAT-RET-02 Slice A1: a return scan records one receipt per parcel, named by its scan key.
ALTER TABLE "return_records"
    ADD COLUMN "receipt_idempotency_key" VARCHAR(128),
    ADD COLUMN "receipt_request_hash" CHAR(64),
    -- Key and hash travel together; a keyed receipt always has its server time and receiving user.
    ADD CONSTRAINT "return_records_receipt_key_check" CHECK (
        ("receipt_idempotency_key" IS NULL AND "receipt_request_hash" IS NULL)
        OR (
            "receipt_idempotency_key" IS NOT NULL AND "receipt_request_hash" IS NOT NULL
            AND char_length("receipt_idempotency_key") BETWEEN 16 AND 128
            AND "receipt_request_hash" ~ '^[0-9a-f]{64}$'
            AND "received_at" IS NOT NULL AND "received_by" IS NOT NULL AND "received_by" <> ''
        )
    );

-- One scan key per shop names one receipt forever (BR-IDEM-01 lineage); NULL keys do not collide.
CREATE UNIQUE INDEX "return_records_merchant_id_receipt_idempotency_key_key" ON "return_records"("merchant_id", "receipt_idempotency_key");
