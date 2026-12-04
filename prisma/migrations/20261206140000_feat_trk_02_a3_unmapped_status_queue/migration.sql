-- FEAT-TRK-02 A3 (D20, D21): carrier raw statuses that no FEAT-TRK-03 mapping version maps, one row
-- per carrier and raw status. Platform data: no merchant, shipment, tracking code or payload.
-- Additive only.
CREATE TABLE "tracking_unmapped_statuses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "carrier_code" "CarrierCodeEnum" NOT NULL,
    "raw_status" VARCHAR(128) NOT NULL,
    "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "seen_count" INTEGER NOT NULL DEFAULT 1,
    "last_reason" VARCHAR(32) NOT NULL,

    CONSTRAINT "tracking_unmapped_statuses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tracking_unmapped_statuses_carrier_code_raw_status_key"
  ON "tracking_unmapped_statuses"("carrier_code", "raw_status");

ALTER TABLE "tracking_unmapped_statuses" ADD CONSTRAINT "tracking_unmapped_statuses_raw_status_check"
  CHECK (char_length("raw_status") >= 1);
ALTER TABLE "tracking_unmapped_statuses" ADD CONSTRAINT "tracking_unmapped_statuses_seen_check"
  CHECK ("last_seen_at" >= "first_seen_at" AND "seen_count" >= 1);
-- The reasons match FEAT-TRK-03 mapTrackingStatus (apps/api/src/tracking-status-mapping/status-mapper.ts).
ALTER TABLE "tracking_unmapped_statuses" ADD CONSTRAINT "tracking_unmapped_statuses_last_reason_check"
  CHECK ("last_reason" IN ('NO_EFFECTIVE_VERSION', 'RAW_STATUS_NOT_MAPPED'));
