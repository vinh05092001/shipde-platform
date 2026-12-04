-- FEAT-BIL-02 Slice A1: adjustments to billed usage, read by the usage statement. Additive only.
-- A1 only reads this table; the adjustment command is Slice A2 (FEAT-BIL-02 D5).
CREATE TABLE "billing_adjustments" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "billable_event_id" UUID NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "reason_code" VARCHAR(32) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_adjustments_kind_check" CHECK ("kind" IN ('WAIVER', 'REINSTATEMENT')),
    CONSTRAINT "billing_adjustments_reason_code_check" CHECK ("reason_code" IN ('AUDIT_REVERSED', 'DUPLICATE_WAYBILL', 'GOODWILL', 'CORRECTION'))
);

-- The adjusted charge must be in the same shop: (merchant_id, id) is the composite FK target.
CREATE UNIQUE INDEX "billable_events_merchant_id_id_key" ON "billable_events"("merchant_id", "id");
-- The usage statement reads one shop's events and adjustments by time.
CREATE INDEX "billable_events_merchant_id_recorded_at_idx" ON "billable_events"("merchant_id", "recorded_at");
CREATE INDEX "billing_adjustments_merchant_id_created_at_idx" ON "billing_adjustments"("merchant_id", "created_at");
CREATE INDEX "billing_adjustments_merchant_id_billable_event_id_idx" ON "billing_adjustments"("merchant_id", "billable_event_id");

ALTER TABLE "billing_adjustments" ADD CONSTRAINT "billing_adjustments_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An adjusted charge cannot be deleted on its own (NO ACTION), only together with its shop.
ALTER TABLE "billing_adjustments" ADD CONSTRAINT "billing_adjustments_merchant_id_billable_event_id_fkey" FOREIGN KEY ("merchant_id", "billable_event_id") REFERENCES "billable_events"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
