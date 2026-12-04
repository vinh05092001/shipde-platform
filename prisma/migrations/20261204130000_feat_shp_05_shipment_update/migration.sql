-- FEAT-SHP-05 Slice A1: carrier updates of a created shipment. One new table; the updated content
-- is an append-only shipment_draft_versions row that becomes current only when the carrier applied it.
CREATE TABLE "shipment_update_commands" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "base_version" INTEGER NOT NULL,
    "new_version" INTEGER NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "changed_fields" TEXT[] NOT NULL,
    "price_affecting" BOOLEAN NOT NULL,
    "fee_vnd" BIGINT,
    "failure_code" VARCHAR(32),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_update_commands_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_update_commands_status_check"
        CHECK ("status" IN ('UPDATING', 'UPDATED', 'UPDATE_FAILED', 'UPDATE_OUTCOME_UNKNOWN')),
    CONSTRAINT "shipment_update_commands_version_check"
        CHECK ("base_version" >= 1 AND "new_version" > "base_version"),
    CONSTRAINT "shipment_update_commands_key_check" CHECK (char_length("idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "shipment_update_commands_hash_check" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
    -- Field names only, from the draft content; at least one, and price_affecting says whether any
    -- of them can move the fee (only the note cannot).
    CONSTRAINT "shipment_update_commands_fields_check" CHECK (
        cardinality("changed_fields") >= 1
        AND "changed_fields" <@ ARRAY['weight_gram', 'length_cm', 'width_cm', 'height_cm', 'declared_value_vnd', 'cod_vnd', 'fee_payer', 'note']::TEXT[]
    ),
    CONSTRAINT "shipment_update_commands_price_check" CHECK (
        "price_affecting" = ("changed_fields" && ARRAY['weight_gram', 'length_cm', 'width_cm', 'height_cm', 'declared_value_vnd', 'cod_vnd', 'fee_payer']::TEXT[])
    ),
    -- A recomputed fee is recorded only for an applied price-affecting update, as integer VND.
    CONSTRAINT "shipment_update_commands_fee_check" CHECK (
        "fee_vnd" IS NULL OR ("status" = 'UPDATED' AND "price_affecting" AND "fee_vnd" >= 0)
    ),
    CONSTRAINT "shipment_update_commands_failure_check" CHECK (
        ("status" = 'UPDATE_FAILED' AND "failure_code" IS NOT NULL
            AND "failure_code" IN ('CARRIER_REJECTED', 'CARRIER_AUTH_REQUIRED', 'CARRIER_UNSUPPORTED', 'CARRIER_UNAVAILABLE'))
        OR ("status" <> 'UPDATE_FAILED' AND "failure_code" IS NULL)
    )
);

-- One Idempotency-Key per shop names one update forever; one unsettled update per shipment (D4).
CREATE UNIQUE INDEX "shipment_update_commands_merchant_id_idempotency_key_key" ON "shipment_update_commands"("merchant_id", "idempotency_key");
CREATE UNIQUE INDEX "shipment_update_commands_open_draft_key" ON "shipment_update_commands"("draft_id") WHERE ("status" IN ('UPDATING', 'UPDATE_OUTCOME_UNKNOWN'));
CREATE INDEX "shipment_update_commands_merchant_id_draft_id_idx" ON "shipment_update_commands"("merchant_id", "draft_id");

ALTER TABLE "shipment_update_commands" ADD CONSTRAINT "shipment_update_commands_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The composite key keeps the shipment in the command's shop; it cannot be deleted under the command.
ALTER TABLE "shipment_update_commands" ADD CONSTRAINT "shipment_update_commands_draft_id_merchant_id_fkey" FOREIGN KEY ("draft_id", "merchant_id") REFERENCES "shipment_drafts"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;
