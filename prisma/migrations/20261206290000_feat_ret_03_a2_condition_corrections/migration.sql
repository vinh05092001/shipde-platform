-- FEAT-RET-03 Slice A2: a checklist's current revision and its append-only correction history.
ALTER TABLE "return_condition_checks"
    ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "corrected_at" TIMESTAMPTZ,
    ADD COLUMN "corrected_by" VARCHAR(255),
    ADD CONSTRAINT "return_condition_checks_revision_check" CHECK (
        "revision" >= 1
        AND ("revision" = 1) = ("corrected_at" IS NULL)
        AND ("corrected_at" IS NULL) = ("corrected_by" IS NULL)
        AND ("corrected_by" IS NULL OR "corrected_by" <> '')
    );

CREATE TABLE "return_condition_corrections" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "check_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "reason" VARCHAR(16) NOT NULL,
    "previous_package_state" VARCHAR(16) NOT NULL,
    "previous_seal_state" VARCHAR(16) NOT NULL,
    "previous_item_state" VARCHAR(16) NOT NULL,
    "previous_received_quantity" INTEGER NOT NULL,
    "previous_damage_state" VARCHAR(16) NOT NULL,
    "previous_outcome" VARCHAR(16) NOT NULL,
    "corrected_at" TIMESTAMPTZ NOT NULL,
    "corrected_by" VARCHAR(255) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "return_condition_corrections_pkey" PRIMARY KEY ("id"),
    -- The revision a correction produced: the first correction makes revision 2.
    CONSTRAINT "return_condition_corrections_values_check" CHECK (
        "revision" >= 2
        AND "reason" IN ('MISCOUNTED', 'MISREAD', 'FOUND_LATER')
        AND "previous_package_state" IN ('INTACT', 'DAMAGED')
        AND "previous_seal_state" IN ('INTACT', 'BROKEN', 'NONE')
        AND "previous_item_state" IN ('MATCHES', 'WRONG_ITEM', 'EMPTY')
        AND "previous_damage_state" IN ('NONE', 'MINOR', 'MAJOR')
        AND "previous_outcome" IN ('OK', 'ISSUE')
        AND "previous_received_quantity" BETWEEN 0 AND 99999
        AND "corrected_by" <> ''
        AND char_length("idempotency_key") BETWEEN 16 AND 128
        AND "request_hash" ~ '^[0-9a-f]{64}$'
    )
);

-- One correction per revision of a checklist; one correction key per shop names one correction.
CREATE UNIQUE INDEX "return_condition_corrections_check_id_revision_key" ON "return_condition_corrections"("check_id", "revision");
CREATE UNIQUE INDEX "return_condition_corrections_merchant_id_idempotency_key_key" ON "return_condition_corrections"("merchant_id", "idempotency_key");

ALTER TABLE "return_condition_corrections" ADD CONSTRAINT "return_condition_corrections_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "return_condition_corrections" ADD CONSTRAINT "return_condition_corrections_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "return_condition_checks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- History is append-only: a recorded correction is never changed.
CREATE FUNCTION "return_condition_corrections_immutable"() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'return_condition_corrections is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "return_condition_corrections_no_update"
    BEFORE UPDATE ON "return_condition_corrections"
    FOR EACH ROW EXECUTE FUNCTION "return_condition_corrections_immutable"();
