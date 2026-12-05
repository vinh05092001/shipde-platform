-- FEAT-RET-03 Slice A1: one condition checklist per scanned return receipt, recorded once.
CREATE TABLE "return_condition_checks" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "return_record_id" UUID NOT NULL,
    "package_state" VARCHAR(16) NOT NULL,
    "seal_state" VARCHAR(16) NOT NULL,
    "item_state" VARCHAR(16) NOT NULL,
    "received_quantity" INTEGER NOT NULL,
    "expected_quantity" INTEGER,
    "damage_state" VARCHAR(16) NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "checked_at" TIMESTAMPTZ NOT NULL,
    "checked_by" VARCHAR(255) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "return_condition_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_condition_checks_states_check" CHECK (
        "package_state" IN ('INTACT', 'DAMAGED')
        AND "seal_state" IN ('INTACT', 'BROKEN', 'NONE')
        AND "item_state" IN ('MATCHES', 'WRONG_ITEM', 'EMPTY')
        AND "damage_state" IN ('NONE', 'MINOR', 'MAJOR')
        AND "outcome" IN ('OK', 'ISSUE')
    ),
    -- An empty parcel holds no goods, and a parcel with no goods counted is empty.
    CONSTRAINT "return_condition_checks_quantity_check" CHECK (
        "received_quantity" BETWEEN 0 AND 99999
        AND ("expected_quantity" IS NULL OR "expected_quantity" >= 0)
        AND (("item_state" = 'EMPTY') = ("received_quantity" = 0))
    ),
    CONSTRAINT "return_condition_checks_actor_key_check" CHECK (
        "checked_by" <> ''
        AND char_length("idempotency_key") BETWEEN 16 AND 128
        AND "request_hash" ~ '^[0-9a-f]{64}$'
    )
);

-- One checklist per receipt; one checklist key per shop names one checklist forever (BR-IDEM-01).
CREATE UNIQUE INDEX "return_condition_checks_return_record_id_key" ON "return_condition_checks"("return_record_id");
CREATE UNIQUE INDEX "return_condition_checks_merchant_id_idempotency_key_key" ON "return_condition_checks"("merchant_id", "idempotency_key");

ALTER TABLE "return_condition_checks" ADD CONSTRAINT "return_condition_checks_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "return_condition_checks" ADD CONSTRAINT "return_condition_checks_return_record_id_fkey" FOREIGN KEY ("return_record_id") REFERENCES "return_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;
