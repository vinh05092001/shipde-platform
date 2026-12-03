-- FEAT-SHP-06 A1: confirmed shipment cancel commands with idempotency and carrier outcome. Additive only.
CREATE TABLE "shipment_cancel_requests" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "reason_code" VARCHAR(32) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "failure_code" VARCHAR(48),
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_cancel_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "shipment_cancel_requests_merchant_id_idempotency_key_key"
  ON "shipment_cancel_requests"("merchant_id", "idempotency_key");
CREATE INDEX "shipment_cancel_requests_merchant_id_shipment_id_idx"
  ON "shipment_cancel_requests"("merchant_id", "shipment_id");
-- D4: at most one cancel in flight (sent, or sent with an unknown outcome) per shipment.
CREATE UNIQUE INDEX "shipment_cancel_requests_one_open_key" ON "shipment_cancel_requests"("shipment_id")
  WHERE "status" IN ('PENDING', 'OUTCOME_UNKNOWN');

ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_merchant_id_fkey"
  FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_shipment_id_fkey"
  FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Lists match REASON_CODES and CANCEL_STATUSES in apps/api/src/shipment-cancel/cancel-input.ts and
-- FAILURE_CODES in apps/api/src/shipment-cancel/cancel-gateway.ts.
ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_reason_code_check"
  CHECK ("reason_code" IN ('CUSTOMER_REQUEST', 'WRONG_INFORMATION', 'OUT_OF_STOCK', 'DUPLICATE', 'OTHER'));
ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_status_check"
  CHECK ("status" IN ('PENDING', 'CANCELLED', 'REJECTED', 'OUTCOME_UNKNOWN', 'MANUAL_REQUIRED'));
ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_failure_code_check"
  CHECK ("failure_code" IS NULL OR "failure_code" IN ('CARRIER_REJECTED', 'CARRIER_UNSUPPORTED',
    'CARRIER_PARTNER_CONFIRMATION_REQUIRED', 'CARRIER_UNAVAILABLE'));
-- A refusal (REJECTED, MANUAL_REQUIRED) always names its failure; no other state has one.
ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_failure_state_check"
  CHECK (("status" IN ('REJECTED', 'MANUAL_REQUIRED')) = ("failure_code" IS NOT NULL));
ALTER TABLE "shipment_cancel_requests" ADD CONSTRAINT "shipment_cancel_requests_values_check"
  CHECK ("attempt" BETWEEN 1 AND 1000 AND "idempotency_key" <> '' AND "request_hash" ~ '^[0-9a-f]{64}$');
