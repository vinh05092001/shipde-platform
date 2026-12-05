-- FEAT-PUP-02 Slice A1: the handover of a pickup request, expected against handed-over parcels.
-- New tables only; existing rows are untouched.
CREATE TABLE "pickup_handovers" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "pickup_request_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "expected_count" INTEGER NOT NULL,
    "handed_over_count" INTEGER NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pickup_handovers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pickup_handovers_status_check" CHECK ("status" IN ('COMPLETE', 'PARTIAL')),
    CONSTRAINT "pickup_handovers_counts_check" CHECK ("expected_count" BETWEEN 1 AND 100 AND "handed_over_count" BETWEEN 0 AND "expected_count"),
    -- COMPLETE exactly when every expected parcel was handed over.
    CONSTRAINT "pickup_handovers_status_counts_check" CHECK (("status" = 'COMPLETE') = ("handed_over_count" = "expected_count")),
    CONSTRAINT "pickup_handovers_key_check" CHECK (char_length("idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "pickup_handovers_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE "pickup_handover_items" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "handover_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,

    CONSTRAINT "pickup_handover_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pickup_handover_items_outcome_check" CHECK ("outcome" IN ('HANDED_OVER', 'MISSING'))
);

-- One handover per pickup request (D5).
CREATE UNIQUE INDEX "pickup_handovers_pickup_request_id_key" ON "pickup_handovers"("pickup_request_id");
CREATE UNIQUE INDEX "pickup_handovers_id_merchant_id_key" ON "pickup_handovers"("id", "merchant_id");
-- One Idempotency-Key per shop names one handover forever.
CREATE UNIQUE INDEX "pickup_handovers_merchant_id_idempotency_key_key" ON "pickup_handovers"("merchant_id", "idempotency_key");
CREATE UNIQUE INDEX "pickup_handover_items_handover_id_shipment_id_key" ON "pickup_handover_items"("handover_id", "shipment_id");

-- Composite keys keep the request and the handover rows in one shop.
ALTER TABLE "pickup_handovers" ADD CONSTRAINT "pickup_handovers_pickup_request_id_merchant_id_fkey" FOREIGN KEY ("pickup_request_id", "merchant_id") REFERENCES "pickup_requests"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pickup_handover_items" ADD CONSTRAINT "pickup_handover_items_handover_id_merchant_id_fkey" FOREIGN KEY ("handover_id", "merchant_id") REFERENCES "pickup_handovers"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pickup_handover_items" ADD CONSTRAINT "pickup_handover_items_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
