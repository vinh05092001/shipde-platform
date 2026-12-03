-- FEAT-BAT-01 A1: settlement periods per carrier account (schema.dbml audit_periods). Additive only.
-- CreateTable
CREATE TABLE "audit_periods" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_periods_merchant_id_carrier_account_id_period_start_idx" ON "audit_periods"("merchant_id", "carrier_account_id", "period_start");

-- AddForeignKey
ALTER TABLE "audit_periods" ADD CONSTRAINT "audit_periods_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_periods" ADD CONSTRAINT "audit_periods_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- FEAT-BAT-01 D3/D4: A1 writes OPEN only (FEAT-BAT-03 adds CLOSED); an inclusive range of at most
-- 366 days. Non-overlap per account is enforced under the account row lock (D5).
ALTER TABLE "audit_periods" ADD CONSTRAINT "audit_periods_values_check" CHECK (
  "status" IN ('OPEN')
  AND "period_end" >= "period_start"
  AND "period_end" - "period_start" <= 365
);
