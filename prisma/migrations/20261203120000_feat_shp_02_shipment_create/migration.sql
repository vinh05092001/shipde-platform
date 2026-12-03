-- FEAT-SHP-02 Slice A1: the carrier create command of a shipment draft. One new table; the draft
-- status gains the create states of ST-SHIPMENT.
-- CREATE_OUTCOME_UNKNOWN is 22 characters; the FEAT-SHP-01 column held 16.
ALTER TABLE "shipment_drafts" ALTER COLUMN "status" TYPE VARCHAR(24);
ALTER TABLE "shipment_drafts" DROP CONSTRAINT "shipment_drafts_status_check";
ALTER TABLE "shipment_drafts" ADD CONSTRAINT "shipment_drafts_status_check"
    CHECK ("status" IN ('DRAFT', 'CREATING', 'CREATED', 'CREATE_FAILED', 'CREATE_OUTCOME_UNKNOWN'));
-- An order keeps one live shipment: a failed create frees it for a new draft (D2).
DROP INDEX "shipment_drafts_open_order_key";
CREATE UNIQUE INDEX "shipment_drafts_open_order_key" ON "shipment_drafts"("merchant_id", "order_id") WHERE ("status" <> 'CREATE_FAILED');

CREATE TABLE "shipment_create_commands" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "draft_version" INTEGER NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "claimed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "manual_reconciliation" BOOLEAN NOT NULL DEFAULT false,
    "waybill_code" VARCHAR(64),
    "failure_code" VARCHAR(32),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_create_commands_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_create_commands_status_check"
        CHECK ("status" IN ('CREATING', 'CREATED', 'CREATE_FAILED', 'CREATE_OUTCOME_UNKNOWN')),
    CONSTRAINT "shipment_create_commands_version_check" CHECK ("draft_version" >= 1),
    CONSTRAINT "shipment_create_commands_attempt_check" CHECK ("attempt" BETWEEN 1 AND 3),
    CONSTRAINT "shipment_create_commands_key_check" CHECK (char_length("idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "shipment_create_commands_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
    -- A created shipment always has its waybill and only then; a failure always names its code.
    CONSTRAINT "shipment_create_commands_waybill_check" CHECK (
        ("status" = 'CREATED' AND "waybill_code" IS NOT NULL AND "waybill_code" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
        OR ("status" <> 'CREATED' AND "waybill_code" IS NULL)
    ),
    CONSTRAINT "shipment_create_commands_failure_check" CHECK (
        ("status" = 'CREATE_FAILED' AND "failure_code" IS NOT NULL
            AND "failure_code" IN ('CARRIER_REJECTED', 'CARRIER_AUTH_REQUIRED', 'CARRIER_UNSUPPORTED', 'CARRIER_UNAVAILABLE'))
        OR ("status" <> 'CREATE_FAILED' AND "failure_code" IS NULL)
    ),
    -- Only an unknown outcome can be waiting for a person to reconcile it.
    CONSTRAINT "shipment_create_commands_manual_check"
        CHECK (NOT "manual_reconciliation" OR "status" = 'CREATE_OUTCOME_UNKNOWN')
);

-- One Idempotency-Key per shop names one create command forever (BR-IDEM-01); one command per draft.
CREATE UNIQUE INDEX "shipment_create_commands_merchant_id_idempotency_key_key" ON "shipment_create_commands"("merchant_id", "idempotency_key");
CREATE UNIQUE INDEX "shipment_create_commands_draft_id_merchant_id_key" ON "shipment_create_commands"("draft_id", "merchant_id");
CREATE INDEX "shipment_create_commands_merchant_id_carrier_account_id_idx" ON "shipment_create_commands"("merchant_id", "carrier_account_id");

ALTER TABLE "shipment_create_commands" ADD CONSTRAINT "shipment_create_commands_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Composite keys keep the draft and the carrier account in the command's shop. Neither can be
-- deleted while the command (an idempotency record) exists.
ALTER TABLE "shipment_create_commands" ADD CONSTRAINT "shipment_create_commands_draft_id_merchant_id_fkey" FOREIGN KEY ("draft_id", "merchant_id") REFERENCES "shipment_drafts"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "shipment_create_commands" ADD CONSTRAINT "shipment_create_commands_merchant_id_carrier_account_id_fkey" FOREIGN KEY ("merchant_id", "carrier_account_id") REFERENCES "carrier_accounts"("merchant_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
