-- FEAT-SHP-06 A2 (D11): the canonical shipping status a Ship Dễ command last synced to the source
-- order, and when. Additive only: existing rows stay null (nothing synced).
ALTER TABLE "orders"
    ADD COLUMN "shipping_status" "ShipmentStatusEnum",
    ADD COLUMN "shipping_status_at" TIMESTAMPTZ;

ALTER TABLE "orders"
    ADD CONSTRAINT "orders_shipping_status_pair_check"
    CHECK (("shipping_status" IS NULL) = ("shipping_status_at" IS NULL));
