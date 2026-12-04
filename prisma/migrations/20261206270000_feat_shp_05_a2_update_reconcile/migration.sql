-- FEAT-SHP-05 Slice A2: background reconciliation of unknown carrier updates (D10-D12). Additive.
ALTER TABLE "shipment_update_commands" ADD COLUMN "manual_reconciliation" BOOLEAN NOT NULL DEFAULT false;

-- Only an unknown update can wait for a person.
ALTER TABLE "shipment_update_commands" ADD CONSTRAINT "shipment_update_commands_manual_check"
    CHECK (NOT "manual_reconciliation" OR "status" = 'UPDATE_OUTCOME_UNKNOWN');

-- UPDATE_NOT_APPLIED: the carrier still shows the old values past the reconcile window (D11).
ALTER TABLE "shipment_update_commands" DROP CONSTRAINT "shipment_update_commands_failure_check";
ALTER TABLE "shipment_update_commands" ADD CONSTRAINT "shipment_update_commands_failure_check" CHECK (
    ("status" = 'UPDATE_FAILED' AND "failure_code" IS NOT NULL
        AND "failure_code" IN ('CARRIER_REJECTED', 'CARRIER_AUTH_REQUIRED', 'CARRIER_UNSUPPORTED', 'CARRIER_UNAVAILABLE', 'UPDATE_NOT_APPLIED'))
    OR ("status" <> 'UPDATE_FAILED' AND "failure_code" IS NULL)
);

-- The reconciler's sweep: open commands no person is waiting on, oldest first (D12).
CREATE INDEX "shipment_update_commands_reconcile_idx" ON "shipment_update_commands"("updated_at")
    WHERE ("status" IN ('UPDATING', 'UPDATE_OUTCOME_UNKNOWN') AND NOT "manual_reconciliation");
