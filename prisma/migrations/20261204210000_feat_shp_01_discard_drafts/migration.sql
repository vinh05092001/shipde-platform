-- FEAT-SHP-01 Slice A2b: an operator discards a shipment draft. DISCARDED is final; like a failed
-- create it frees the order for a new draft (D12). Existing rows are untouched.
ALTER TABLE "shipment_drafts" DROP CONSTRAINT "shipment_drafts_status_check";
ALTER TABLE "shipment_drafts" ADD CONSTRAINT "shipment_drafts_status_check"
    CHECK ("status" IN ('DRAFT', 'CREATING', 'CREATED', 'CREATE_FAILED', 'CREATE_OUTCOME_UNKNOWN', 'DISCARDED'));
DROP INDEX "shipment_drafts_open_order_key";
CREATE UNIQUE INDEX "shipment_drafts_open_order_key" ON "shipment_drafts"("merchant_id", "order_id") WHERE ("status" NOT IN ('CREATE_FAILED', 'DISCARDED'));
