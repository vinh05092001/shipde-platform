-- FEAT-SHP-03 Slice A1: the idempotency record of a bulk create request. Rows are not stored here;
-- each row is a FEAT-SHP-02 create command keyed from the batch id and the row index.
CREATE TABLE "shipment_bulk_create_batches" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "row_count" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_bulk_create_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_bulk_create_batches_key_check" CHECK (char_length("idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "shipment_bulk_create_batches_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
    -- BULK_CREATE_MAX_ROWS in shipment-bulk-create-policy.ts.
    CONSTRAINT "shipment_bulk_create_batches_rows_check" CHECK ("row_count" BETWEEN 1 AND 20)
);

-- One Idempotency-Key per shop names one batch forever.
CREATE UNIQUE INDEX "shipment_bulk_create_batches_merchant_id_idempotency_key_key" ON "shipment_bulk_create_batches"("merchant_id", "idempotency_key");

ALTER TABLE "shipment_bulk_create_batches" ADD CONSTRAINT "shipment_bulk_create_batches_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
