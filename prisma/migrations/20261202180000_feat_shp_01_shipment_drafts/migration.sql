-- FEAT-SHP-01 Slice A1: versioned shipment drafts linked to a source order. New tables only.
CREATE TABLE "shipment_drafts" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "create_idempotency_key" VARCHAR(128) NOT NULL,
    "create_request_hash" CHAR(64) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_drafts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_drafts_status_check" CHECK ("status" IN ('DRAFT')),
    CONSTRAINT "shipment_drafts_version_check" CHECK ("version" >= 1),
    CONSTRAINT "shipment_drafts_key_check" CHECK (char_length("create_idempotency_key") BETWEEN 16 AND 128),
    CONSTRAINT "shipment_drafts_hash_check" CHECK ("create_request_hash" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE "shipment_draft_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "weight_gram" INTEGER NOT NULL,
    "length_cm" INTEGER,
    "width_cm" INTEGER,
    "height_cm" INTEGER,
    "declared_value_vnd" BIGINT NOT NULL,
    "cod_vnd" BIGINT NOT NULL,
    "fee_payer" VARCHAR(16) NOT NULL,
    "note" VARCHAR(500),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_draft_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "shipment_draft_versions_version_check" CHECK ("version" >= 1),
    CONSTRAINT "shipment_draft_versions_weight_check" CHECK ("weight_gram" BETWEEN 1 AND 1000000),
    -- All three dimensions or none, each 1..1000 cm. The IS NOT NULL tests keep a partial triple
    -- from evaluating to UNKNOWN, which a CHECK would accept.
    CONSTRAINT "shipment_draft_versions_dimensions_check" CHECK (
        ("length_cm" IS NULL AND "width_cm" IS NULL AND "height_cm" IS NULL)
        OR (
            "length_cm" IS NOT NULL AND "width_cm" IS NOT NULL AND "height_cm" IS NOT NULL
            AND "length_cm" BETWEEN 1 AND 1000 AND "width_cm" BETWEEN 1 AND 1000 AND "height_cm" BETWEEN 1 AND 1000
        )
    ),
    -- Integer VND within the JavaScript safe-integer range the API reads back.
    CONSTRAINT "shipment_draft_versions_declared_value_check" CHECK ("declared_value_vnd" BETWEEN 0 AND 9007199254740991),
    CONSTRAINT "shipment_draft_versions_cod_check" CHECK ("cod_vnd" BETWEEN 0 AND 9007199254740991),
    CONSTRAINT "shipment_draft_versions_fee_payer_check" CHECK ("fee_payer" IN ('SHOP', 'RECIPIENT', 'OTHER')),
    CONSTRAINT "shipment_draft_versions_note_check" CHECK ("note" IS NULL OR btrim("note") <> '')
);

CREATE INDEX "shipment_drafts_merchant_id_order_id_idx" ON "shipment_drafts"("merchant_id", "order_id");
CREATE UNIQUE INDEX "shipment_drafts_id_merchant_id_key" ON "shipment_drafts"("id", "merchant_id");
-- One Idempotency-Key per shop names one draft forever (BR-IDEM-01 lineage).
CREATE UNIQUE INDEX "shipment_drafts_merchant_id_create_idempotency_key_key" ON "shipment_drafts"("merchant_id", "create_idempotency_key");
-- At most one open draft per source order (D5).
CREATE UNIQUE INDEX "shipment_drafts_open_order_key" ON "shipment_drafts"("merchant_id", "order_id") WHERE ("status" = 'DRAFT');
CREATE INDEX "shipment_draft_versions_merchant_id_draft_id_idx" ON "shipment_draft_versions"("merchant_id", "draft_id");
CREATE UNIQUE INDEX "shipment_draft_versions_draft_id_version_key" ON "shipment_draft_versions"("draft_id", "version");

ALTER TABLE "shipment_drafts" ADD CONSTRAINT "shipment_drafts_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The composite key keeps every draft in its order's shop; an order with drafts is not deleted alone.
ALTER TABLE "shipment_drafts" ADD CONSTRAINT "shipment_drafts_order_id_merchant_id_fkey" FOREIGN KEY ("order_id", "merchant_id") REFERENCES "orders"("id", "merchant_id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "shipment_draft_versions" ADD CONSTRAINT "shipment_draft_versions_draft_id_merchant_id_fkey" FOREIGN KEY ("draft_id", "merchant_id") REFERENCES "shipment_drafts"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Saved versions are history: a save inserts the next version and never rewrites an earlier one (D2).
CREATE FUNCTION shipment_draft_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'shipment_draft_versions rows are immutable' USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER trg_shipment_draft_versions_immutable
BEFORE UPDATE ON "shipment_draft_versions"
FOR EACH ROW EXECUTE FUNCTION shipment_draft_versions_immutable();
