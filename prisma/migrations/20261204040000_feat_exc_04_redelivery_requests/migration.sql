-- FEAT-EXC-04 A1: confirmed redelivery requests of delivery exception cases. Additive only.
CREATE TABLE "exception_redelivery_requests" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "idempotency_key_hash" CHAR(64) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "path" VARCHAR(24) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "capability_outcome" VARCHAR(40),
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exception_redelivery_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "exception_redelivery_requests_key_hash_key"
  ON "exception_redelivery_requests"("merchant_id", "case_id", "idempotency_key_hash");
CREATE INDEX "exception_redelivery_requests_merchant_id_created_at_idx"
  ON "exception_redelivery_requests"("merchant_id", "created_at");
-- At most one open request per case. The list matches OPEN_STATUSES in
-- apps/api/src/exception-redelivery/redelivery-rules.ts.
CREATE UNIQUE INDEX "exception_redelivery_requests_open_case_key"
  ON "exception_redelivery_requests"("case_id")
  WHERE "status" IN ('PENDING_DISPATCH', 'CHECKLIST_OPEN');

ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "exception_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- These lists match RedeliveryPath, RedeliveryStatus and CapabilityRefusal in
-- apps/api/src/exception-redelivery/redelivery-rules.ts and carrier-capabilities/capability-check.ts.
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_path_check"
  CHECK ("path" IN ('CARRIER_COMMAND', 'MANUAL_CHECKLIST'));
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_status_check"
  CHECK ("status" IN ('PENDING_DISPATCH', 'CHECKLIST_OPEN'));
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_outcome_check"
  CHECK ("capability_outcome" IS NULL OR "capability_outcome" IN ('UNSUPPORTED',
    'PARTNER_CONFIRMATION_REQUIRED', 'TEMPORARILY_UNAVAILABLE'));
-- A carrier command has no refusal and is pending dispatch; a checklist names the refusal.
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_path_shape_check"
  CHECK (("path" = 'CARRIER_COMMAND' AND "status" = 'PENDING_DISPATCH' AND "capability_outcome" IS NULL)
    OR ("path" = 'MANUAL_CHECKLIST' AND "status" = 'CHECKLIST_OPEN' AND "capability_outcome" IS NOT NULL));
ALTER TABLE "exception_redelivery_requests" ADD CONSTRAINT "exception_redelivery_requests_hash_check"
  CHECK ("idempotency_key_hash" ~ '^[0-9a-f]{64}$' AND "request_hash" ~ '^[0-9a-f]{64}$');
