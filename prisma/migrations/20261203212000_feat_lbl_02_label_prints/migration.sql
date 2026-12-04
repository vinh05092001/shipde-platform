-- FEAT-LBL-02 A1: one row per label printed, numbered per shipment. Additive only.
CREATE TABLE "shipment_label_prints" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "print_number" INTEGER NOT NULL,
    "paper_size" VARCHAR(8) NOT NULL,
    "dpi" INTEGER NOT NULL,
    "paper_size_source" VARCHAR(16) NOT NULL,
    "printed_by" UUID NOT NULL,
    "printed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_label_prints_pkey" PRIMARY KEY ("id")
);

-- D4: the per-shipment number is unique, so two concurrent prints cannot both claim it.
CREATE UNIQUE INDEX "shipment_label_prints_shipment_id_print_number_key"
  ON "shipment_label_prints"("shipment_id", "print_number");
CREATE INDEX "shipment_label_prints_merchant_id_printed_at_idx"
  ON "shipment_label_prints"("merchant_id", "printed_at");

ALTER TABLE "shipment_label_prints" ADD CONSTRAINT "shipment_label_prints_merchant_id_fkey"
  FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shipment_label_prints" ADD CONSTRAINT "shipment_label_prints_shipment_id_fkey"
  FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The lists match PAPER_SIZES, DPIS and the source values in apps/api/src/labels/label-print-input.ts.
ALTER TABLE "shipment_label_prints" ADD CONSTRAINT "shipment_label_prints_print_number_check"
  CHECK ("print_number" >= 1);
ALTER TABLE "shipment_label_prints" ADD CONSTRAINT "shipment_label_prints_paper_size_check"
  CHECK ("paper_size" IN ('A6', 'A5', 'A4', 'K80'));
ALTER TABLE "shipment_label_prints" ADD CONSTRAINT "shipment_label_prints_dpi_check"
  CHECK ("dpi" IN (203, 300));
ALTER TABLE "shipment_label_prints" ADD CONSTRAINT "shipment_label_prints_paper_size_source_check"
  CHECK ("paper_size_source" IN ('REQUEST', 'WAREHOUSE', 'DEFAULT'));
