-- FEAT-SRC-02 Slice A1: lineage of orders ingested from an OMS/POS. Additive only.
-- One row names one order per (shop, source system, external order id) forever (BR-IDEM-01 lineage).
CREATE TABLE "order_ingestions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "source_system" VARCHAR(16) NOT NULL,
    "external_order_id" VARCHAR(128) NOT NULL,
    "payload_hash" CHAR(64) NOT NULL,
    "channel" VARCHAR(8) NOT NULL,
    "mapping_version" VARCHAR(16) NOT NULL,
    "batch_id" UUID NOT NULL,
    "row_no" INTEGER NOT NULL,
    "ingested_by" UUID NOT NULL,
    "ingested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_ingestions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_ingestions_source_system_check" CHECK ("source_system" IN ('PANCAKE', 'HARAVAN', 'SAPO', 'KIOTVIET')),
    -- Visible ASCII only: never empty, padded or holding control characters.
    CONSTRAINT "order_ingestions_external_order_id_check" CHECK ("external_order_id" ~ '^[!-~]+$'),
    CONSTRAINT "order_ingestions_payload_hash_check" CHECK ("payload_hash" ~ '^[0-9a-f]{64}$'),
    -- FEAT-IMP-01 adds 'FILE' together with the source file, revision and row it records.
    CONSTRAINT "order_ingestions_channel_check" CHECK ("channel" IN ('API')),
    CONSTRAINT "order_ingestions_mapping_version_check" CHECK ("mapping_version" IN ('src-02.a1')),
    CONSTRAINT "order_ingestions_row_no_check" CHECK ("row_no" BETWEEN 1 AND 100)
);

CREATE UNIQUE INDEX "order_ingestions_merchant_id_source_system_external_order_id_key" ON "order_ingestions"("merchant_id", "source_system", "external_order_id");
CREATE UNIQUE INDEX "order_ingestions_order_id_merchant_id_key" ON "order_ingestions"("order_id", "merchant_id");
CREATE INDEX "order_ingestions_merchant_id_batch_id_idx" ON "order_ingestions"("merchant_id", "batch_id");

-- The composite key keeps the lineage row in its order's shop.
ALTER TABLE "order_ingestions" ADD CONSTRAINT "order_ingestions_order_id_merchant_id_fkey" FOREIGN KEY ("order_id", "merchant_id") REFERENCES "orders"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;
