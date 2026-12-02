-- FEAT-SRC-01 Slice A1: manual source order on the existing tenant-owned orders table.
-- Additive only: every new orders column is nullable, so Pancake rows are unchanged.
ALTER TABLE "orders" ADD COLUMN "recipient_district" VARCHAR(128),
ADD COLUMN "recipient_ward" VARCHAR(128),
ADD COLUMN "fee_payer" VARCHAR(16),
ADD COLUMN "note" VARCHAR(500),
ADD COLUMN "created_by" UUID,
ADD COLUMN "create_idempotency_key" VARCHAR(128),
ADD COLUMN "create_request_hash" CHAR(64);

-- One Idempotency-Key per shop names one order forever (BR-IDEM-01 lineage). NULLs stay distinct.
CREATE UNIQUE INDEX "orders_merchant_id_create_idempotency_key_key" ON "orders"("merchant_id", "create_idempotency_key");
CREATE UNIQUE INDEX "orders_id_merchant_id_key" ON "orders"("id", "merchant_id");

CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "sku" VARCHAR(64),
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_items_quantity_positive" CHECK ("quantity" > 0)
);

CREATE INDEX "order_items_merchant_id_order_id_idx" ON "order_items"("merchant_id", "order_id");
CREATE UNIQUE INDEX "order_items_order_id_line_no_key" ON "order_items"("order_id", "line_no");

-- The composite key keeps every item in its order's shop.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_merchant_id_fkey" FOREIGN KEY ("order_id", "merchant_id") REFERENCES "orders"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;
