-- FEAT-BIL-02 Slice A3: each shop's price versions, read by the usage statement. Additive only.
-- A version is never changed (D16); the command that publishes one is Slice A3b (D21).
CREATE TABLE "billing_price_versions" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "unit_price_vnd" INTEGER NOT NULL,
    "effective_from" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_price_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_price_versions_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9._-]{0,31}$'),
    CONSTRAINT "billing_price_versions_unit_price_vnd_check" CHECK ("unit_price_vnd" BETWEEN 0 AND 10000000)
);

CREATE UNIQUE INDEX "billing_price_versions_merchant_id_code_key" ON "billing_price_versions"("merchant_id", "code");
-- One version per instant; the statement looks up the latest effective_from at or before billed_at.
CREATE UNIQUE INDEX "billing_price_versions_merchant_id_effective_from_key" ON "billing_price_versions"("merchant_id", "effective_from");

ALTER TABLE "billing_price_versions" ADD CONSTRAINT "billing_price_versions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A published price is never rewritten: a new price is a new version.
CREATE FUNCTION billing_price_versions_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'billing_price_versions rows are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER billing_price_versions_no_update BEFORE UPDATE ON "billing_price_versions"
    FOR EACH ROW EXECUTE FUNCTION billing_price_versions_immutable();
