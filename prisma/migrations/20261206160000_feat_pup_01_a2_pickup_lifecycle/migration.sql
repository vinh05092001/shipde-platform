-- FEAT-PUP-01 Slice A2: a pickup request is REQUESTED, HANDED_OVER or CANCELLED (D9).
-- Adds the two cancel columns; existing requests keep their values except the status backfill below.
ALTER TABLE "pickup_requests" ADD COLUMN "cancelled_at" TIMESTAMPTZ;
ALTER TABLE "pickup_requests" ADD COLUMN "cancelled_by" UUID;

ALTER TABLE "pickup_requests" DROP CONSTRAINT "pickup_requests_status_check";
-- A3 widens this list again with the carrier submission states.
ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_status_check" CHECK ("status" IN ('REQUESTED', 'HANDED_OVER', 'CANCELLED'));

-- A request whose handover was recorded before this slice is handed over.
UPDATE "pickup_requests" SET "status" = 'HANDED_OVER'
WHERE "id" IN (SELECT "pickup_request_id" FROM "pickup_handovers");

-- The cancel columns are set exactly when the request is cancelled.
ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_cancel_check" CHECK (
    ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL)
    AND ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
);

-- D11: the day's requests of a shop in list order.
CREATE INDEX "pickup_requests_merchant_id_pickup_date_window_start_idx" ON "pickup_requests"("merchant_id", "pickup_date", "window_start", "id");
