-- FEAT-BAT-03 A1: close and reopen settlement periods (audit_periods). Additive only.
-- AlterTable
ALTER TABLE "audit_periods" ADD COLUMN     "closed_at" TIMESTAMPTZ,
ADD COLUMN     "closed_by" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "audit_periods_merchant_id_id_key" ON "audit_periods"("merchant_id", "id");

-- CreateTable
CREATE TABLE "audit_period_transitions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "audit_period_id" UUID NOT NULL,
    "action" VARCHAR(16) NOT NULL,
    "reason_code" VARCHAR(32),
    "note" TEXT,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "result_snapshot" JSONB NOT NULL,
    "actor_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_period_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_period_transitions_merchant_id_audit_period_id_create_idx" ON "audit_period_transitions"("merchant_id", "audit_period_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "audit_period_transitions_merchant_id_idempotency_key_key" ON "audit_period_transitions"("merchant_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "audit_period_transitions" ADD CONSTRAINT "audit_period_transitions_merchant_id_audit_period_id_fkey" FOREIGN KEY ("merchant_id", "audit_period_id") REFERENCES "audit_periods"("merchant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- FEAT-BAT-03 D1: a period is OPEN or CLOSED, and closed_at/closed_by are set exactly while CLOSED.
ALTER TABLE "audit_periods" DROP CONSTRAINT "audit_periods_values_check";
ALTER TABLE "audit_periods" ADD CONSTRAINT "audit_periods_values_check" CHECK (
  "status" IN ('OPEN', 'CLOSED')
  AND "period_end" >= "period_start"
  AND "period_end" - "period_start" <= 365
);
ALTER TABLE "audit_periods" ADD CONSTRAINT "audit_periods_close_check" CHECK (
  ("status" = 'OPEN' AND "closed_at" IS NULL AND "closed_by" IS NULL)
  OR ("status" = 'CLOSED' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL)
);

-- FEAT-BAT-03 D4/D5: a close carries no reason; a reopen carries a listed reason code and a
-- non-blank note of at most 500 code points. Keys follow the 16-128 character convention.
-- IS NOT NULL guards each IN: IN over NULL is unknown, and a CHECK passes an unknown result.
ALTER TABLE "audit_period_transitions" ADD CONSTRAINT "audit_period_transitions_values_check" CHECK (
  (
    ("action" = 'CLOSE' AND "reason_code" IS NULL AND "note" IS NULL)
    OR (
      "action" = 'REOPEN'
      AND "reason_code" IS NOT NULL
      AND "reason_code" IN ('LATE_CARRIER_DATA', 'BANK_CORRECTION', 'AUDIT_CORRECTION', 'OTHER')
      AND "note" IS NOT NULL
      AND btrim("note") <> ''
      AND char_length("note") <= 500
    )
  )
  AND char_length("idempotency_key") BETWEEN 16 AND 128
  AND "request_hash" ~ '^[0-9a-f]{64}$'
);
