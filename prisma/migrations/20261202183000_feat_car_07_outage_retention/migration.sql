-- FEAT-CAR-07 A2: one outage incident per DOWN period (AC-07) and retention by age (AC-08).
-- Additive only. Incidents hold ids and times; no payload, credential or recipient data.
-- CreateTable
CREATE TABLE "carrier_outage_incidents" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,

    CONSTRAINT "carrier_outage_incidents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "carrier_outage_incidents_resolved_check"
      CHECK ("resolved_at" IS NULL OR "resolved_at" >= "opened_at")
);

-- CreateIndex
CREATE INDEX "carrier_outage_incidents_merchant_id_account_id_opened_at_idx" ON "carrier_outage_incidents"("merchant_id", "account_id", "opened_at");

-- At most one open incident per account (D9): concurrent sweeps cannot open a second one.
CREATE UNIQUE INDEX "carrier_outage_incidents_one_open" ON "carrier_outage_incidents"("merchant_id", "account_id") WHERE ("resolved_at" IS NULL);

-- AddForeignKey
ALTER TABLE "carrier_outage_incidents" ADD CONSTRAINT "carrier_outage_incidents_merchant_id_account_id_fkey" FOREIGN KEY ("merchant_id", "account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Retention and the outage sweep select by age across tenants (D10).
CREATE INDEX "carrier_call_events_occurred_at_idx" ON "carrier_call_events"("occurred_at");
