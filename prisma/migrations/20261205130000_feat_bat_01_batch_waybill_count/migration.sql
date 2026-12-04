-- FEAT-BAT-01 A2 (D11): the number of waybills the carrier statement says a settlement batch covers.
-- Additive only. NULL means the carrier did not state a count (batches registered before A2 too);
-- it is never back-filled as 0.
-- AlterTable
ALTER TABLE "settlement_batches" ADD COLUMN "carrier_reported_waybill_count" INTEGER;

-- The API range 0..1,000,000 per batch; NULL passes (not stated).
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_waybill_count_check" CHECK (
  "carrier_reported_waybill_count" IS NULL
  OR "carrier_reported_waybill_count" BETWEEN 0 AND 1000000
);
