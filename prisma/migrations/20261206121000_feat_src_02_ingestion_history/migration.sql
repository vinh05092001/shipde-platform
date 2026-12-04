-- FEAT-SRC-02 Slice B3: the stored outcome of every processed ingestion batch (D26). Additive only.
-- Codes only, never server messages, payloads, recipient data or a client correlation id.
CREATE TABLE "order_ingestion_batches" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "source_system" VARCHAR(16) NOT NULL,
    "channel" VARCHAR(8) NOT NULL,
    "row_count" INTEGER NOT NULL,
    "created_count" INTEGER NOT NULL,
    "replayed_count" INTEGER NOT NULL,
    "rejected_count" INTEGER NOT NULL,
    "ingested_by" UUID NOT NULL,
    "ingested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_ingestion_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_ingestion_batches_source_system_check" CHECK ("source_system" IN ('PANCAKE', 'HARAVAN', 'SAPO', 'KIOTVIET')),
    -- FILE is the FEAT-IMP-01 channel (D7); its batches are stored the same way.
    CONSTRAINT "order_ingestion_batches_channel_check" CHECK ("channel" IN ('API', 'FILE')),
    CONSTRAINT "order_ingestion_batches_counts_check" CHECK (
        "row_count" BETWEEN 1 AND 100
        AND "created_count" >= 0 AND "replayed_count" >= 0 AND "rejected_count" >= 0
        AND "created_count" + "replayed_count" + "rejected_count" = "row_count"
    )
);

CREATE UNIQUE INDEX "order_ingestion_batches_id_merchant_id_key" ON "order_ingestion_batches"("id", "merchant_id");
CREATE INDEX "order_ingestion_batches_merchant_id_ingested_at_id_idx" ON "order_ingestion_batches"("merchant_id", "ingested_at" DESC, "id" DESC);
CREATE INDEX "order_ingestion_batches_merchant_id_ingested_by_ingested_at_idx" ON "order_ingestion_batches"("merchant_id", "ingested_by", "ingested_at" DESC);

CREATE TABLE "order_ingestion_batch_rows" (
    "batch_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "row_no" INTEGER NOT NULL,
    "external_order_id" VARCHAR(128),
    "outcome" VARCHAR(8) NOT NULL,
    "order_id" UUID,
    "error_status" INTEGER,
    "error_code" VARCHAR(64),
    -- [{field, code}] of a rejected row: parser paths and codes only (FEAT-SRC-02 D10).
    "error_fields" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "order_ingestion_batch_rows_pkey" PRIMARY KEY ("batch_id", "row_no"),
    CONSTRAINT "order_ingestion_batch_rows_row_no_check" CHECK ("row_no" BETWEEN 1 AND 100),
    CONSTRAINT "order_ingestion_batch_rows_external_order_id_check" CHECK ("external_order_id" ~ '^[!-~]+$'),
    CONSTRAINT "order_ingestion_batch_rows_error_fields_check" CHECK (jsonb_typeof("error_fields") = 'array'),
    -- An order exactly for CREATED and REPLAYED, an error exactly for REJECTED (as the response).
    CONSTRAINT "order_ingestion_batch_rows_outcome_check" CHECK (
        ("outcome" IN ('CREATED', 'REPLAYED') AND "order_id" IS NOT NULL
            AND "error_status" IS NULL AND "error_code" IS NULL AND "error_fields" = '[]'::jsonb)
        OR ("outcome" = 'REJECTED' AND "order_id" IS NULL
            AND "error_status" BETWEEN 400 AND 499 AND "error_code" ~ '^[A-Z][A-Z0-9_]*$')
    )
);

-- The composite key keeps every row in its batch's shop.
ALTER TABLE "order_ingestion_batch_rows" ADD CONSTRAINT "order_ingestion_batch_rows_batch_id_merchant_id_fkey" FOREIGN KEY ("batch_id", "merchant_id") REFERENCES "order_ingestion_batches"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;
