-- FEAT-BIL-01 Slice A1: one billable event per (shop, carrier account, waybill). Additive only.
-- The unique key is the billing idempotency record (BR-BIL-01, BR-BIL-03, DEC-012).
CREATE TABLE "billable_events" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "waybill" VARCHAR(128) NOT NULL,
    "shipment_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "statement_row_id" UUID NOT NULL,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billable_events_pkey" PRIMARY KEY ("id"),
    -- Visible ASCII only: never empty, padded or holding control characters.
    CONSTRAINT "billable_events_waybill_check" CHECK ("waybill" ~ '^[!-~]+$')
);

CREATE UNIQUE INDEX "billable_events_merchant_id_carrier_account_id_waybill_key" ON "billable_events"("merchant_id", "carrier_account_id", "waybill");
CREATE INDEX "billable_events_merchant_id_statement_id_idx" ON "billable_events"("merchant_id", "statement_id");

ALTER TABLE "billable_events" ADD CONSTRAINT "billable_events_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The composite key keeps the event in its account's shop; an account with billed usage cannot be
-- deleted on its own (NO ACTION), only together with its shop.
ALTER TABLE "billable_events" ADD CONSTRAINT "billable_events_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
