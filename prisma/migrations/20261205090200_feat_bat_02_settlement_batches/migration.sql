-- FEAT-BAT-02 A1: settlement batches with independent carrier transfer and bank statuses (BR-BAT-01,
-- schema.dbml settlement_batches). Additive only.
-- CreateTable
CREATE TABLE "settlement_batches" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "external_batch_ref" VARCHAR(64) NOT NULL,
    "carrier_reported_amount_vnd" BIGINT NOT NULL,
    "carrier_transfer_status" VARCHAR(16) NOT NULL DEFAULT 'NOT_REPORTED',
    "carrier_reported_on" DATE,
    "bank_status" VARCHAR(16) NOT NULL DEFAULT 'NO_DATA',
    "bank_received_amount_vnd" BIGINT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "settlement_batches_merchant_id_period_id_created_at_idx" ON "settlement_batches"("merchant_id", "period_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_batches_merchant_id_carrier_account_id_external__key" ON "settlement_batches"("merchant_id", "carrier_account_id", "external_batch_ref");

-- CreateIndex
CREATE UNIQUE INDEX "audit_periods_merchant_id_id_carrier_account_id_key" ON "audit_periods"("merchant_id", "id", "carrier_account_id");

-- AddForeignKey: a batch belongs to a period of the same shop and carries that period's account.
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_merchant_id_period_id_carrier_account_i_fkey" FOREIGN KEY ("merchant_id", "period_id", "carrier_account_id") REFERENCES "audit_periods"("merchant_id", "id", "carrier_account_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- FEAT-BAT-02 D3/D7: each status is tied only to its own columns. The carrier status follows the
-- report day; the bank status follows the bank total compared with the control amount. Every
-- branch is NOT NULL-safe (a NULL comparison would pass a CHECK), and amounts stay exact JSON
-- integers (0..2^53-1).
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_values_check" CHECK (
  "external_batch_ref" <> ''
  AND "carrier_reported_amount_vnd" BETWEEN 0 AND 9007199254740991
  AND ("bank_received_amount_vnd" IS NULL OR "bank_received_amount_vnd" BETWEEN 0 AND 9007199254740991)
  AND "carrier_transfer_status" IN ('NOT_REPORTED', 'REPORTED')
  AND ("carrier_transfer_status" = 'REPORTED') = ("carrier_reported_on" IS NOT NULL)
  AND "bank_status" IN ('NO_DATA', 'UNMATCHED', 'MATCHED_FULL', 'RECEIVED_SHORT', 'RECEIVED_OVER')
  AND CASE "bank_status"
    WHEN 'NO_DATA' THEN "bank_received_amount_vnd" IS NULL
    WHEN 'UNMATCHED' THEN "bank_received_amount_vnd" IS NOT NULL AND "bank_received_amount_vnd" = 0
    WHEN 'MATCHED_FULL' THEN "bank_received_amount_vnd" IS NOT NULL AND "bank_received_amount_vnd" > 0
      AND "bank_received_amount_vnd" = "carrier_reported_amount_vnd"
    WHEN 'RECEIVED_SHORT' THEN "bank_received_amount_vnd" IS NOT NULL AND "bank_received_amount_vnd" > 0
      AND "bank_received_amount_vnd" < "carrier_reported_amount_vnd"
    WHEN 'RECEIVED_OVER' THEN "bank_received_amount_vnd" IS NOT NULL AND "bank_received_amount_vnd" > 0
      AND "bank_received_amount_vnd" > "carrier_reported_amount_vnd"
    ELSE FALSE
  END
);
