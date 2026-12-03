-- FEAT-SHP-04 Slice A1: link a waybill made in the carrier portal or by hand to a shipment draft.
-- One new table; the draft status gains the create states of ST-SHIPMENT.
-- The status list, width and open-order index below are exactly those of FEAT-SHP-02's create
-- migration (D2), so either merge order leaves one schema. CREATE_OUTCOME_UNKNOWN is 22 characters.
ALTER TABLE "shipment_drafts" ALTER COLUMN "status" TYPE VARCHAR(24);
ALTER TABLE "shipment_drafts" DROP CONSTRAINT "shipment_drafts_status_check";
ALTER TABLE "shipment_drafts" ADD CONSTRAINT "shipment_drafts_status_check"
    CHECK ("status" IN ('DRAFT', 'CREATING', 'CREATED', 'CREATE_FAILED', 'CREATE_OUTCOME_UNKNOWN'));
-- An order keeps one live shipment: a linked (CREATED) draft still holds it; only a failed create frees it.
DROP INDEX "shipment_drafts_open_order_key";
CREATE UNIQUE INDEX "shipment_drafts_open_order_key" ON "shipment_drafts"("merchant_id", "order_id") WHERE ("status" <> 'CREATE_FAILED');

CREATE TABLE "shipment_waybill_links" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "draft_version" INTEGER NOT NULL,
    "shipment_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "waybill_code" VARCHAR(64) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "linked_by" UUID NOT NULL,
    "linked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_waybill_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_waybill_links_version_check" CHECK ("draft_version" >= 1),
    -- Stored upper-case, as shipments.tracking_code; no spaces, never empty.
    CONSTRAINT "shipment_waybill_links_waybill_check" CHECK ("waybill_code" ~ '^[A-Z0-9][A-Z0-9._-]{0,63}$'),
    CONSTRAINT "shipment_waybill_links_source_check" CHECK ("source" IN ('CARRIER_PORTAL', 'MANUAL'))
);

-- One link per draft and per shipment.
CREATE UNIQUE INDEX "shipment_waybill_links_draft_id_merchant_id_key" ON "shipment_waybill_links"("draft_id", "merchant_id");
CREATE UNIQUE INDEX "shipment_waybill_links_shipment_id_key" ON "shipment_waybill_links"("shipment_id");
CREATE INDEX "shipment_waybill_links_merchant_id_carrier_account_id_idx" ON "shipment_waybill_links"("merchant_id", "carrier_account_id");

ALTER TABLE "shipment_waybill_links" ADD CONSTRAINT "shipment_waybill_links_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Composite keys keep the draft and the carrier account in the link's shop; neither is deleted
-- while the link (the audit lineage of the shipment) exists.
ALTER TABLE "shipment_waybill_links" ADD CONSTRAINT "shipment_waybill_links_draft_id_merchant_id_fkey" FOREIGN KEY ("draft_id", "merchant_id") REFERENCES "shipment_drafts"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "shipment_waybill_links" ADD CONSTRAINT "shipment_waybill_links_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "shipment_waybill_links" ADD CONSTRAINT "shipment_waybill_links_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
