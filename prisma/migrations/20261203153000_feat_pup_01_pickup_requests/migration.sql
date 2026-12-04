-- FEAT-PUP-01 Slice A1: pickup requests grouping shipments of one carrier account and warehouse.
-- New tables only; existing rows are untouched.
CREATE TABLE "pickup_requests" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'REQUESTED',
    "pickup_date" DATE NOT NULL,
    "shift" VARCHAR(16) NOT NULL,
    "window_start" TIMESTAMPTZ NOT NULL,
    "window_end" TIMESTAMPTZ NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pickup_requests_pkey" PRIMARY KEY ("id"),
    -- A1 only records requests; later slices widen this list with the submission states.
    CONSTRAINT "pickup_requests_status_check" CHECK ("status" IN ('REQUESTED')),
    CONSTRAINT "pickup_requests_shift_check" CHECK ("shift" IN ('MORNING', 'AFTERNOON', 'EVENING')),
    CONSTRAINT "pickup_requests_window_check" CHECK ("window_end" > "window_start"),
    CONSTRAINT "pickup_requests_key_check" CHECK (char_length("idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "pickup_requests_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE "pickup_request_items" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "pickup_request_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "released_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pickup_request_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pickup_requests_id_merchant_id_key" ON "pickup_requests"("id", "merchant_id");
-- One Idempotency-Key per shop names one pickup request forever.
CREATE UNIQUE INDEX "pickup_requests_merchant_id_idempotency_key_key" ON "pickup_requests"("merchant_id", "idempotency_key");
CREATE INDEX "pickup_requests_merchant_id_warehouse_id_pickup_date_idx" ON "pickup_requests"("merchant_id", "warehouse_id", "pickup_date");
CREATE UNIQUE INDEX "pickup_request_items_pickup_request_id_shipment_id_key" ON "pickup_request_items"("pickup_request_id", "shipment_id");
CREATE INDEX "pickup_request_items_merchant_id_shipment_id_idx" ON "pickup_request_items"("merchant_id", "shipment_id");
-- A shipment is in at most one open pickup request (D5).
CREATE UNIQUE INDEX "pickup_request_items_open_shipment_key" ON "pickup_request_items"("shipment_id") WHERE ("released_at" IS NULL);

ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Composite keys keep the account and warehouse in the request's own shop.
ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_warehouse_id_merchant_id_fkey" FOREIGN KEY ("warehouse_id", "merchant_id") REFERENCES "warehouses"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "pickup_request_items" ADD CONSTRAINT "pickup_request_items_pickup_request_id_merchant_id_fkey" FOREIGN KEY ("pickup_request_id", "merchant_id") REFERENCES "pickup_requests"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pickup_request_items" ADD CONSTRAINT "pickup_request_items_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
