-- FEAT-LBL-03 A1: one row per waybill whose label is void (cancelled, or switched to another carrier).
-- Additive only.
CREATE TABLE "shipment_label_voids" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "tracking_code" VARCHAR(128) NOT NULL,
    "reason" VARCHAR(24) NOT NULL,
    "voided_by" UUID NOT NULL,
    "voided_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_label_voids_pkey" PRIMARY KEY ("id")
);

-- D2: one void per waybill, so a repeated void writes nothing.
CREATE UNIQUE INDEX "shipment_label_voids_shipment_id_carrier_code_tracking_code_key"
  ON "shipment_label_voids"("shipment_id", "carrier_code", "tracking_code");
CREATE INDEX "shipment_label_voids_merchant_id_shipment_id_idx"
  ON "shipment_label_voids"("merchant_id", "shipment_id");

ALTER TABLE "shipment_label_voids" ADD CONSTRAINT "shipment_label_voids_merchant_id_fkey"
  FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shipment_label_voids" ADD CONSTRAINT "shipment_label_voids_shipment_id_fkey"
  FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The list matches VOID_REASONS in apps/api/src/labels/label-validity.ts.
ALTER TABLE "shipment_label_voids" ADD CONSTRAINT "shipment_label_voids_reason_check"
  CHECK ("reason" IN ('SHIPMENT_CANCELLED', 'CARRIER_SWITCHED'));
ALTER TABLE "shipment_label_voids" ADD CONSTRAINT "shipment_label_voids_tracking_code_check"
  CHECK ("tracking_code" <> '');
