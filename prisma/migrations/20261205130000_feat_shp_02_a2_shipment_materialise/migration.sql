-- FEAT-SHP-02 Slice A2: a created command names the shipment it materialised (D11); a person can
-- settle an unknown outcome as not created (D12); the background reconciler finds open commands
-- through a partial index (D13).
ALTER TABLE "shipment_create_commands" ADD COLUMN "shipment_id" UUID;
CREATE UNIQUE INDEX "shipment_create_commands_merchant_id_shipment_id_key" ON "shipment_create_commands"("merchant_id", "shipment_id");
-- The shipment is in the command's shop; it outlives nothing it was made from.
ALTER TABLE "shipment_create_commands" ADD CONSTRAINT "shipment_create_commands_merchant_id_shipment_id_fkey" FOREIGN KEY ("merchant_id", "shipment_id") REFERENCES "shipments"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- Only a created command names a shipment.
ALTER TABLE "shipment_create_commands" ADD CONSTRAINT "shipment_create_commands_shipment_check"
    CHECK ("shipment_id" IS NULL OR "status" = 'CREATED');

ALTER TABLE "shipment_create_commands" DROP CONSTRAINT "shipment_create_commands_failure_check";
ALTER TABLE "shipment_create_commands" ADD CONSTRAINT "shipment_create_commands_failure_check" CHECK (
    ("status" = 'CREATE_FAILED' AND "failure_code" IS NOT NULL
        AND "failure_code" IN ('CARRIER_REJECTED', 'CARRIER_AUTH_REQUIRED', 'CARRIER_UNSUPPORTED', 'CARRIER_UNAVAILABLE', 'CONFIRMED_NOT_CREATED'))
    OR ("status" <> 'CREATE_FAILED' AND "failure_code" IS NULL)
);

CREATE INDEX "shipment_create_commands_open_idx" ON "shipment_create_commands"("updated_at")
    WHERE "status" IN ('CREATING', 'CREATE_OUTCOME_UNKNOWN') AND NOT "manual_reconciliation";
